"""Reads and writes OEP's entries in Windows Credential Manager.

Started by the adapter with one action and a JSON request on standard input; the answer is JSON on standard output and
the exit code says whether it worked. Values travel only through those two pipes, never through arguments, the
environment or a file.

  mcp Save          {"name", "value"}                       stores OEP/MCP/<name>
  mcp Read          {"names"}                               -> {name: value} from OEP/MCP/<name>, else the user environment
  mcp ReadTargets   {"entries": [{"name", "target"}], "allowUserEnvironment"}   -> {name: value}
  mcp WriteTarget   {"target", "value" | null}              stores or removes one target
  project Read      {"target"}                              -> the value, or null
  project Write     {"target", "value"}
  project Delete    {"target"}
  project List      {"prefix"}                              -> the targets that start with the prefix

This replaces the parts of Invoke-OEPMcpCredentials.ps1 and Invoke-OEPProjectSecrets.ps1 that compiled C# with Add-Type
at every call, which company antivirus flags. The same Windows calls (CredRead, CredWrite, CredDelete and CredEnumerate
in advapi32.dll) are made through ctypes on the Python OEP carries.
"""
import ctypes
import json
import sys
import winreg
from ctypes import wintypes

BOOL, DWORD, LPVOID, LPCWSTR, LPWSTR = wintypes.BOOL, wintypes.DWORD, wintypes.LPVOID, wintypes.LPCWSTR, wintypes.LPWSTR
advapi32 = ctypes.WinDLL('advapi32', use_last_error=True)
GENERIC, LOCAL_MACHINE, NOT_FOUND = 1, 2, 1168


class Credential(ctypes.Structure):
    _fields_ = [('Flags', DWORD), ('Type', DWORD), ('Target', LPWSTR), ('Comment', LPWSTR),
                ('Written', wintypes.FILETIME), ('Size', DWORD), ('Blob', LPVOID), ('Persist', DWORD),
                ('AttributeCount', DWORD), ('Attributes', LPVOID), ('Alias', LPWSTR), ('User', LPWSTR)]


def api(name, result, *arguments):
    function = getattr(advapi32, name)
    function.restype = result
    function.argtypes = arguments
    return function


CredRead = api('CredReadW', BOOL, LPCWSTR, DWORD, DWORD, ctypes.POINTER(ctypes.POINTER(Credential)))
CredWrite = api('CredWriteW', BOOL, ctypes.POINTER(Credential), DWORD)
CredDelete = api('CredDeleteW', BOOL, LPCWSTR, DWORD, DWORD)
CredEnumerate = api('CredEnumerateW', BOOL, LPCWSTR, DWORD, ctypes.POINTER(DWORD),
                    ctypes.POINTER(ctypes.POINTER(ctypes.POINTER(Credential))))
CredFree = api('CredFree', None, LPVOID)


def text(value):
    if not isinstance(value, str):
        raise TypeError('text')
    return value


def read(target):
    """The value stored under a target, None when there is no such entry."""
    found = ctypes.POINTER(Credential)()
    if not CredRead(text(target), GENERIC, 0, ctypes.byref(found)):
        if ctypes.get_last_error() == NOT_FOUND:
            return None
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        credential = found.contents
        return ctypes.string_at(credential.Blob, credential.Size).decode('utf-8', 'replace') if credential.Size else ''
    finally:
        CredFree(found)


def write(target, value):
    data = ctypes.create_string_buffer(text(value).encode('utf-8'))
    size = len(data) - 1
    try:
        credential = Credential(Type=GENERIC, Target=text(target), Persist=LOCAL_MACHINE, Size=size,
                                Blob=ctypes.cast(data, LPVOID))
        if not CredWrite(ctypes.byref(credential), 0):
            raise ctypes.WinError(ctypes.get_last_error())
    finally:
        # The copy this process handed to Windows does not stay in memory.
        ctypes.memset(data, 0, len(data))


def delete(target):
    if not CredDelete(text(target), GENERIC, 0) and ctypes.get_last_error() != NOT_FOUND:
        raise ctypes.WinError(ctypes.get_last_error())


def targets(prefix):
    count = DWORD(0)
    found = ctypes.POINTER(ctypes.POINTER(Credential))()
    if not CredEnumerate(text(prefix) + '*', 0, ctypes.byref(count), ctypes.byref(found)):
        if ctypes.get_last_error() == NOT_FOUND:
            return []
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        names = []
        for index in range(count.value):
            credential = found[index].contents
            # The filter of Windows ignores case. A target counts only if it starts with the prefix exactly.
            if credential.Type == GENERIC and credential.Target and credential.Target.startswith(prefix):
                names.append(credential.Target)
        return names
    finally:
        CredFree(found)


def user_environment(name):
    """A variable of the user's own environment as it is stored, None when it is not set."""
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, 'Environment') as key:
            value, kind = winreg.QueryValueEx(key, text(name))
    except OSError:
        return None
    if kind == winreg.REG_EXPAND_SZ:
        return winreg.ExpandEnvironmentStrings(value)
    return value if kind == winreg.REG_SZ else None


def mcp(action, request):
    if action == 'Save':
        write('OEP/MCP/' + text(request['name']), request['value'])
        return None
    if action == 'Read':
        values = {}
        for name in request['names']:
            # A sign-in token (OEP_MCP_OAUTH_*) is too long for Credential Manager and lives in the user environment.
            value = None if text(name).upper().startswith('OEP_MCP_OAUTH_') else read('OEP/MCP/' + name)
            value = value or user_environment(name)
            if value:
                values[name] = value
        return values
    if action == 'ReadTargets':
        values = {}
        for entry in request['entries']:
            value = read(entry['target'])
            if value is None and request.get('allowUserEnvironment'):
                value = user_environment(entry['name'])
            if value is not None:
                values[text(entry['name'])] = value
        return values
    if action == 'WriteTarget':
        if request.get('value') is None:
            delete(request['target'])
        else:
            write(request['target'], request['value'])
        return None
    raise ValueError('action')


def project(action, request):
    if action == 'Read':
        return read(request['target'])
    if action == 'Write':
        write(request['target'], request['value'])
        return None
    if action == 'Delete':
        delete(request['target'])
        return None
    if action == 'List':
        return targets(request['prefix'])
    raise ValueError('action')


def main(arguments):
    try:
        if len(arguments) != 2 or arguments[0] not in ('mcp', 'project'):
            return 2
        request = json.loads(sys.stdin.buffer.read().decode('utf-8'))
        if not isinstance(request, dict):
            return 2
        result = (mcp if arguments[0] == 'mcp' else project)(arguments[1], request)
        if result is not None or arguments == ['project', 'Read']:
            sys.stdout.write(json.dumps(result))
        sys.stdout.flush()
        return 0
    except BaseException:
        # No message: an error text could repeat a target or a value.
        return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
