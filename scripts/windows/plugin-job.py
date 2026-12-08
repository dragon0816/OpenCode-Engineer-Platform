"""Runs one plugin worker (staged Python, or Git for a project terminal) isolated in an AppContainer and a Windows Job.

Started by the adapter (apps/adapter/src/plugins/python.ts) with its settings in OEP_PLUGIN_* environment variables.
The worker reads and writes this wrapper's standard handles, so the adapter talks to it directly. The wrapper creates a
one-time AppContainer profile, gives that profile read access to the stage (and write access to the declared output
folder), starts the worker suspended in a Job with one process and a memory limit, verifies its token and its Job
membership before it runs a single instruction, and afterwards ends the Job, verifies that it is empty and deletes the
profile.

This replaces plugin-job.ps1, which loaded OEP's own compiled code or compiled it with Add-Type. Company antivirus
quarantines the first and flags the second, so the same steps now run on the Python OEP carries (see oep_job.py).
Exit codes: 0, 2 when isolation could not be set up or verified, 3 when the Python worker failed.
"""
import ctypes
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import oep_job as native  # noqa: E402
from oep_job import BOOL, DWORD, HANDLE, LPCWSTR, LPVOID, LPWSTR, api  # noqa: E402

advapi32 = ctypes.WinDLL('advapi32', use_last_error=True)
userenv = ctypes.WinDLL('userenv', use_last_error=True)
kernelbase = ctypes.WinDLL('kernelbase', use_last_error=True)
ole32 = ctypes.WinDLL('ole32', use_last_error=True)
HRESULT = ctypes.c_long
PSID = LPVOID

CreateAppContainerProfile = api(userenv, 'CreateAppContainerProfile', HRESULT, LPCWSTR, LPCWSTR, LPCWSTR, LPVOID, DWORD,
                                ctypes.POINTER(PSID))
DeleteAppContainerProfile = api(userenv, 'DeleteAppContainerProfile', HRESULT, LPCWSTR)
DeriveAppContainerSid = api(userenv, 'DeriveAppContainerSidFromAppContainerName', HRESULT, LPCWSTR, ctypes.POINTER(PSID))
GetAppContainerFolderPath = api(userenv, 'GetAppContainerFolderPath', HRESULT, LPCWSTR, ctypes.POINTER(LPVOID))
DeriveCapabilitySids = api(kernelbase, 'DeriveCapabilitySidsFromName', BOOL, LPCWSTR, ctypes.POINTER(LPVOID),
                           ctypes.POINTER(DWORD), ctypes.POINTER(LPVOID), ctypes.POINTER(DWORD))
CoTaskMemFree = api(ole32, 'CoTaskMemFree', None, LPVOID)
LocalFree = api(native.kernel32, 'LocalFree', LPVOID, LPVOID)
FreeSid = api(advapi32, 'FreeSid', LPVOID, PSID)
EqualSid = api(advapi32, 'EqualSid', BOOL, PSID, PSID)
ConvertSidToStringSid = api(advapi32, 'ConvertSidToStringSidW', BOOL, PSID, ctypes.POINTER(LPWSTR))
OpenProcessToken = api(advapi32, 'OpenProcessToken', BOOL, HANDLE, DWORD, ctypes.POINTER(HANDLE))
GetTokenInformation = api(advapi32, 'GetTokenInformation', BOOL, HANDLE, ctypes.c_int, LPVOID, DWORD, ctypes.POINTER(DWORD))
GetNamedSecurityInfo = api(advapi32, 'GetNamedSecurityInfoW', DWORD, LPCWSTR, ctypes.c_int, DWORD, LPVOID, LPVOID,
                           ctypes.POINTER(LPVOID), LPVOID, ctypes.POINTER(LPVOID))
SetNamedSecurityInfo = api(advapi32, 'SetNamedSecurityInfoW', DWORD, LPWSTR, ctypes.c_int, DWORD, LPVOID, LPVOID, LPVOID, LPVOID)
OpenSCManager = api(advapi32, 'OpenSCManagerW', LPVOID, LPCWSTR, LPCWSTR, DWORD)
OpenService = api(advapi32, 'OpenServiceW', LPVOID, LPVOID, LPCWSTR, DWORD)
QueryServiceStatus = api(advapi32, 'QueryServiceStatus', BOOL, LPVOID, LPVOID)
CloseServiceHandle = api(advapi32, 'CloseServiceHandle', BOOL, LPVOID)

# File rights as the rules name them. An allow rule also carries Synchronize, a deny rule does not.
SYNCHRONIZE = 0x100000
DENY_WRITE = 0x116 | 0x10000 | 0x40 | 0x40000 | 0x80000  # Write, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership
ALLOW_READ = 0x200A9 | SYNCHRONIZE  # ReadAndExecute
ALLOW_MODIFY = 0x301BF | SYNCHRONIZE
GRANT_ACCESS, DENY_ACCESS = 1, 3
SE_FILE_OBJECT, DACL_SECURITY_INFORMATION = 1, 4
REPARSE_POINT = 0x400
SECURITY_CAPABILITIES_ATTRIBUTE, ALL_APPLICATION_PACKAGES_POLICY_ATTRIBUTE = 0x00020009, 0x0002000F
DETACHED_PROCESS = 0x00000008
ACTIVE_PROCESS_LIMIT, PROCESS_MEMORY_LIMIT, JOB_TIME_LIMIT = 0x8, 0x100, 0x4
CPU_RATE_CONTROL = 15


class Trustee(ctypes.Structure):
    _fields_ = [('Multiple', LPVOID), ('Operation', ctypes.c_int), ('Form', ctypes.c_int), ('Type', ctypes.c_int),
                ('Name', LPVOID)]


class ExplicitAccess(ctypes.Structure):
    _fields_ = [('Permissions', DWORD), ('Mode', ctypes.c_int), ('Inheritance', DWORD), ('Trustee', Trustee)]


class SidAndAttributes(ctypes.Structure):
    _fields_ = [('Sid', PSID), ('Attributes', DWORD)]


class SecurityCapabilities(ctypes.Structure):
    _fields_ = [('Sid', PSID), ('Capabilities', ctypes.POINTER(SidAndAttributes)), ('Count', DWORD), ('Reserved', DWORD)]


class CpuRate(ctypes.Structure):
    _fields_ = [('ControlFlags', DWORD), ('Rate', DWORD)]


SetEntriesInAcl = api(advapi32, 'SetEntriesInAclW', DWORD, DWORD, ctypes.POINTER(ExplicitAccess), LPVOID, ctypes.POINTER(LPVOID))


def checked(result):
    """Raises for a failed HRESULT."""
    if result < 0:
        raise ctypes.WinError(result & 0xFFFFFFFF)


def is_link(path):
    return bool(os.lstat(path).st_file_attributes & REPARSE_POINT)


def add_rule(path, sid, mode, rights):
    """Adds one rule for `sid` to a folder, inherited by everything in it. The folder's other rules stay as they are."""
    old, descriptor, new = LPVOID(), LPVOID(), LPVOID()
    error = GetNamedSecurityInfo(path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, None, None, ctypes.byref(old), None,
                                 ctypes.byref(descriptor))
    if error:
        raise ctypes.WinError(error)
    try:
        # Trustee form 0 names the account by its SID; inheritance 3 is "this folder, subfolders and files".
        entry = ExplicitAccess(rights, mode, 3, Trustee(None, 0, 0, 0, sid))
        error = SetEntriesInAcl(1, ctypes.byref(entry), old, ctypes.byref(new))
        if error:
            raise ctypes.WinError(error)
        try:
            error = SetNamedSecurityInfo(path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, None, None, new, None)
            if error:
                raise ctypes.WinError(error)
        finally:
            LocalFree(new)
    finally:
        LocalFree(descriptor)


def set_integrity(path, level, tree):
    """Sets the folder's integrity label with Windows' own icacls. Nothing of this wrapper's handles reaches it."""
    icacls = os.path.join(os.environ['SystemRoot'], 'System32', 'icacls.exe')
    done = subprocess.run([icacls, path, '/setintegritylevel', '(OI)(CI)' + level] + (['/T'] if tree else []),
                          stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                          creationflags=native.CREATE_NO_WINDOW)
    if done.returncode != 0:
        raise RuntimeError('integrity level')


def services_running(*names):
    """Whether these Windows services run. The firewall services enforce the AppContainer's network isolation."""
    manager = OpenSCManager(None, None, 0x0001)
    if not manager:
        raise native.failure()
    try:
        for name in names:
            service = OpenService(manager, name, 0x0004)
            if not service:
                raise native.failure()
            try:
                status = (DWORD * 7)()
                if not QueryServiceStatus(service, status):
                    raise native.failure()
                if status[1] != 4:
                    return False
            finally:
                CloseServiceHandle(service)
        return True
    finally:
        CloseServiceHandle(manager)


def sid_text(sid):
    text = LPWSTR()
    if not ConvertSidToStringSid(sid, ctypes.byref(text)):
        raise native.failure()
    try:
        return text.value
    finally:
        LocalFree(ctypes.cast(text, LPVOID))


def create_profile(name):
    """Creates the AppContainer profile. Returns its SID (to be freed with FreeSid) and its folder."""
    sid = PSID()
    checked(CreateAppContainerProfile(name, name, 'OEP plugin worker', None, 0, ctypes.byref(sid)))
    try:
        folder = LPVOID()
        checked(GetAppContainerFolderPath(sid_text(sid), ctypes.byref(folder)))
        try:
            return sid, ctypes.wstring_at(folder.value)
        finally:
            CoTaskMemFree(folder)
    except BaseException:
        FreeSid(sid)
        DeleteAppContainerProfile(name)
        raise


def quote(value):
    """One argument of a Windows command line, as the C runtime reads it."""
    result, escapes = ['"'], 0
    for character in value:
        if character == '\\':
            escapes += 1
            continue
        if character == '"':
            result.append('\\' * (escapes + 1))
        result.append('\\' * escapes + character)
        escapes = 0
    return ''.join(result) + '\\' * (escapes * 2) + '"'


def token_value(token, kind, size=4096):
    data = ctypes.create_string_buffer(size)
    if not GetTokenInformation(token, kind, data, size, ctypes.byref(DWORD(0))):
        raise RuntimeError('Plugin AppContainer token verification failed')
    return data


def verify_container(process, sid, registry_read):
    """
    The new process must be what was asked for before it runs: in an AppContainer, in this profile, with the one
    capability it was given, and without the rights of "all application packages".
    """
    token = HANDLE()
    if not OpenProcessToken(process, 0x0008, ctypes.byref(token)):
        raise native.failure()
    try:
        # TokenIsAppContainer, TokenAppContainerSid, TokenCapabilities and TokenIsLessPrivilegedAppContainer.
        # The SIDs Windows returns lie inside these buffers, so both stay referenced until they have been compared.
        container, capabilities = token_value(token, 31), token_value(token, 30)
        if (DWORD.from_buffer(token_value(token, 29)).value != 1 or
                not EqualSid(sid, LPVOID.from_buffer(container).value) or
                DWORD.from_buffer(capabilities).value != 1 or
                not EqualSid(registry_read, LPVOID.from_buffer(capabilities, ctypes.sizeof(LPVOID)).value) or
                DWORD.from_buffer(token_value(token, 47)).value != 1):
            raise RuntimeError('Plugin AppContainer token verification failed')
    finally:
        native.CloseHandle(token)


def free_sids(array, count):
    if not array.value:
        return
    for index in range(count):
        LocalFree(LPVOID.from_address(array.value + index * ctypes.sizeof(LPVOID)).value)
    LocalFree(array)


def start_plugin(job, executable, arguments, directory, name):
    """Starts the worker suspended in the Job and the AppContainer, verifies it and lets it run. Returns its handle."""
    attributes = job.attributes(4)
    sid = PSID()
    groups, capability_sids = LPVOID(), LPVOID()
    group_count, capability_count = DWORD(0), DWORD(0)
    try:
        checked(DeriveAppContainerSid(name, ctypes.byref(sid)))
        # Windows' loader needs the OS registry-read capability for desktop Python in a less privileged AppContainer.
        if (not DeriveCapabilitySids('registryRead', ctypes.byref(groups), ctypes.byref(group_count),
                                     ctypes.byref(capability_sids), ctypes.byref(capability_count)) or
                capability_count.value != 1):
            raise native.failure()
        registry_read = LPVOID.from_address(capability_sids.value).value
        capability = SidAndAttributes(registry_read, 4)
        attributes.values.append(capability)
        attributes.add(SECURITY_CAPABILITIES_ATTRIBUTE, SecurityCapabilities(sid, ctypes.pointer(capability), 1, 0))
        attributes.add(ALL_APPLICATION_PACKAGES_POLICY_ATTRIBUTE, DWORD(1))
        handles = native.standard_handles()
        for handle in handles:
            if not native.SetHandleInformation(handle, native.HANDLE_FLAG_INHERIT, native.HANDLE_FLAG_INHERIT):
                raise native.failure()
        attributes.add(native.HANDLE_LIST_ATTRIBUTE, (HANDLE * 3)(*handles))
        command = ' '.join(quote(value) for value in [executable] + list(arguments))
        # DETACHED_PROCESS avoids creating a console host in the worker's restricted Job.
        process = native.create_process(executable, command, directory, attributes,
                                        native.CREATE_SUSPENDED | DETACHED_PROCESS, True, handles)
        try:
            verify_container(process.Process, sid, registry_read)
            if job.members() != [process.ProcessId]:
                raise RuntimeError('Plugin Job membership failed')
            if native.ResumeThread(process.Thread) == 0xFFFFFFFF:
                raise native.failure()
            return process.Process
        except BaseException:
            native.TerminateProcess(process.Process, 1)
            native.CloseHandle(process.Process)
            raise
        finally:
            native.CloseHandle(process.Thread)
    finally:
        attributes.close()
        if sid.value:
            FreeSid(sid)
        free_sids(groups, group_count.value)
        free_sids(capability_sids, capability_count.value)


def plugin_limits(sandbox):
    """One process and a memory limit per worker. A builder sandbox also gets a CPU time limit."""
    limits = native.ExtendedLimits()
    limits.Basic.Flags = ACTIVE_PROCESS_LIMIT | PROCESS_MEMORY_LIMIT
    limits.Basic.ActiveLimit = 1
    limits.ProcessMemory = 768 * 1024 * 1024
    if sandbox:
        memory, cpu, _ = sandbox
        limits.Basic.Flags |= JOB_TIME_LIMIT
        limits.Basic.JobTime = cpu
        limits.ProcessMemory = memory
    return limits


def is_hex32(value):
    return bool(value) and len(value) == 32 and all(c in '0123456789abcdef' for c in value)


class Run:
    """What has to be undone when the wrapper ends, whichever way it ends."""
    job = None
    name = None
    profile_created = False
    mutex = None
    verified_stop = False


def work(run, environment):
    if not is_hex32(environment.get('OEP_PLUGIN_INSTANCE')):
        raise ValueError('Invalid plugin worker instance')
    run.name = 'OEP.Plugin.' + environment['OEP_PLUGIN_INSTANCE']
    project = environment.get('OEP_PLUGIN_PROJECT')
    if project:
        if not is_hex32(project):
            raise ValueError('Invalid project profile')
        run.name = 'OEP.Project.' + project
        # One worker at a time uses a project's profile.
        run.mutex = native.take_mutex('Global\\%s.%s' % (run.name, native.current_user_sid()))
        if not run.mutex:
            return 2
    if environment.get('OEP_PLUGIN_RECOVER') == '1':
        # Retires the profile of a worker whose wrapper ended without doing so. "Not found" is as good as deleted.
        result = DeleteAppContainerProfile(run.name) & 0xFFFFFFFF
        return 0 if result in (0, 0x80070002, 0x80070490) else 2
    owner = native.open_owner(int(environment['OEP_PLUGIN_OWNER']))
    if not services_running('BFE', 'MpsSvc'):
        raise RuntimeError('Network isolation unavailable')
    sid, profile = create_profile(run.name)
    run.profile_created = True
    try:
        profile_directory = os.path.dirname(profile.rstrip('\\/'))
        packages = os.path.dirname(profile_directory)
        if (os.path.basename(profile_directory).lower() != run.name.lower() or os.path.basename(packages).lower() != 'packages'
                or is_link(profile_directory)):
            raise RuntimeError('Unexpected plugin profile location')
        # The worker cannot write to its own profile folder: nothing it leaves there can outlive it.
        folders = [profile_directory]
        for parent, names, _ in os.walk(profile_directory):
            folders += [os.path.join(parent, name) for name in names]
        for folder in folders:
            if is_link(folder):
                raise RuntimeError('Unsafe plugin profile')
            add_rule(folder, sid, DENY_ACCESS, DENY_WRITE)
        set_integrity(profile_directory, 'M', True)
        stage = environment['OEP_PLUGIN_STAGE']
        terminal = environment.get('OEP_PLUGIN_TERMINAL')
        git = environment.get('OEP_PLUGIN_GIT')
        add_rule(stage, sid, GRANT_ACCESS, ALLOW_READ)
        if environment.get('OEP_PLUGIN_WORKSPACE') == '1':
            output = os.path.join(stage, 'workspace', *(['project'] if terminal == 'write' else
                                                         ['project', 'output'] if terminal else ['output']))
            if not os.path.isdir(output) or is_link(output):
                raise RuntimeError('Unsafe worker output path')
            add_rule(output, sid, GRANT_ACCESS, ALLOW_MODIFY)
            set_integrity(output, 'L', False)
    finally:
        FreeSid(sid)
    stop = environment.get('OEP_PLUGIN_STOP')
    timeout = int(environment['OEP_PLUGIN_TIMEOUT'])
    sandbox = None
    if environment.get('OEP_PLUGIN_SANDBOX'):
        # Builder sandbox limits: process memory bytes, CPU milliseconds and CPU rate percent.
        parts = environment['OEP_PLUGIN_SANDBOX'].split(',')
        if (len(parts) != 3 or not all(part.isascii() and part.isdigit() for part in parts) or
                not 8 <= len(parts[0]) <= 11 or not 3 <= len(parts[1]) <= 7 or not 1 <= len(parts[2]) <= 3):
            raise ValueError('Invalid sandbox limits')
        sandbox = (int(parts[0]), int(parts[1]) * 10000, int(parts[2]))
        if sandbox[0] < 64 * 1024 * 1024 or sandbox[1] <= 0 or not 1 <= sandbox[2] <= 100:
            raise ValueError('Sandbox limits')
    # The worker inherits this wrapper's environment. It must not learn the wrapper's settings.
    for variable in [key for key in environment if key.upper().startswith('OEP_PLUGIN_')]:
        del environment[variable]
    environment.pop('__PYVENV_LAUNCHER__', None)
    # The worker never gets OEP's own LOCALAPPDATA, TEMP or TMP. Windows sets them for an AppContainer process to
    # "<LOCALAPPDATA it inherits>\Packages\<container>\AC" and "...\AC\Temp", while the profile itself always lives in
    # the user's real local app data. With OEP's LOCALAPPDATA moved elsewhere (an isolated install, 1.0.54 acceptance)
    # those folders did not exist, and the bootstrap probe saw "not found" instead of "access denied". Giving the worker
    # the local app data that holds its profile makes its folders the profile's own AC folders, which exist. This is safe:
    # the worker learns no other host folder, and the profile is denied to it for writing above, which the bootstrap probe
    # still checks for each of these folders (a writable or readable folder still fails the probe).
    container = os.path.join(profile_directory, 'AC')
    environment.update({'LOCALAPPDATA': os.path.dirname(packages), 'TEMP': os.path.join(container, 'Temp'),
                        'TMP': os.path.join(container, 'Temp')})
    stopped = lambda: bool(stop) and os.path.isfile(stop)
    if native.has_exited(owner) or stopped():
        return 2
    run.job = native.Job(limits=plugin_limits(sandbox))
    if sandbox:
        # A hard cap on the CPU rate, in hundredths of a percent.
        rate = CpuRate(0x1 | 0x4, sandbox[2] * 100)
        if not native.SetInformationJobObject(run.job.handle, CPU_RATE_CONTROL, ctypes.byref(rate), ctypes.sizeof(rate)):
            raise native.failure()
    if git:
        with open(os.path.join(stage, 'git-args.json'), 'r', encoding='utf-8-sig') as file:
            git_arguments = json.load(file)
        if not isinstance(git_arguments, list) or not all(isinstance(value, str) for value in git_arguments):
            raise ValueError('Invalid Git arguments')
        environment.update({'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': 'NUL', 'GIT_OPTIONAL_LOCKS': '0',
                            'GIT_TERMINAL_PROMPT': '0', 'GIT_NO_REPLACE_OBJECTS': '1', 'GIT_NO_LAZY_FETCH': '1',
                            'GIT_ATTR_NOSYSTEM': '1', 'GIT_CEILING_DIRECTORIES': os.path.join(stage, 'workspace'),
                            'LC_ALL': 'C'})
        environment.pop('GIT_ALLOW_PROTOCOL', None)
        process = start_plugin(run.job, git, git_arguments, os.path.join(stage, 'workspace', 'project'), run.name)
    else:
        process = start_plugin(run.job, os.path.join(stage, 'python.exe'),
                               ['-I', '-S', '-B', '-u', os.path.join(stage, 'bootstrap.py')], stage, run.name)
    started = time.monotonic()
    while True:
        waited = native.WaitForSingleObject(process, 100)
        if waited == native.WAIT_OBJECT_0:
            break
        if waited != native.WAIT_TIMEOUT:
            raise native.failure()
        if native.has_exited(owner) or stopped() or (time.monotonic() - started) * 1000 >= timeout:
            return 2
    code = DWORD(0)
    if not native.GetExitCodeProcess(process, ctypes.byref(code)):
        raise native.failure()
    # Exactly one process ran in the Job, and none is left.
    if run.job.terminate_and_wait(3000) != (1, 0):
        return 2
    run.verified_stop = True
    if git:
        with open(os.path.join(os.path.dirname(stage), 'exit-code'), 'w', encoding='ascii', newline='') as file:
            file.write(str(code.value))
    elif code.value != 0:
        return 3
    return 0


def main():
    environment = os.environ
    clean = environment.get('OEP_PLUGIN_CLEAN')
    run = Run()
    try:
        code = work(run, environment)
    except BaseException:
        try:
            sys.stderr.write('Plugin worker isolation failed\n')
        except Exception:
            pass
        code = 2
    # What follows runs however the work ended. The "clean" file tells the adapter that nothing is left to recover.
    try:
        if run.job:
            try:
                if not run.verified_stop and run.job.terminate_and_wait(3000)[1] != 0:
                    raise RuntimeError('Plugin Job did not empty')
            finally:
                run.job.close()
        if run.profile_created and DeleteAppContainerProfile(run.name) != 0:
            return 2
        if run.mutex:
            native.release_mutex(run.mutex)
        if clean:
            with open(clean, 'w', encoding='ascii'):
                pass
    except BaseException:
        return 1
    return code


if __name__ == '__main__':
    native.leave(main())
