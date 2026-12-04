"""The Windows proxy settings and proxy sign-in for OEP's web access, as JSON lines on standard input and output.

Started once by the adapter (apps/adapter/src/opencode/system-proxy.ts) when web access first needs it, and kept until
OEP ends. It prints {"ready":true} and then answers one request per line:

  {"id":1,"op":"config"}                                    Internet Options and the Edge proxy policy
  {"id":2,"op":"auto","url":...,"pac":...,"detect":bool}    the PAC or WPAD answer for one URL
  {"id":3,"op":"auth","ctx":...,"package":"Negotiate"|"NTLM","target":...,"challenge":base64}   one SSPI round
  {"id":4,"op":"free","ctx":...}                            ends an SSPI exchange

This replaces oep-system-proxy.exe and the Windows PowerShell script that compiled the same code with Add-Type. Company
antivirus quarantines an unsigned program and flags run-time compilation, so the same Windows calls (winhttp.dll,
secur32.dll, the registry) are now made through ctypes on the Python OEP carries. No credential is read or kept here:
SSPI signs in as the current Windows user and returns only the token for one proxy.
"""
import base64
import ctypes
import json
import sys
import winreg
from ctypes import wintypes

BOOL, DWORD, LPVOID, LPCWSTR = wintypes.BOOL, wintypes.DWORD, wintypes.LPVOID, wintypes.LPCWSTR
ULONG = ctypes.c_ulong
winhttp = ctypes.WinDLL('winhttp', use_last_error=True)
kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
secur32 = ctypes.WinDLL('secur32', use_last_error=True)


class IEConfig(ctypes.Structure):
    _fields_ = [('AutoDetect', BOOL), ('AutoConfigUrl', LPVOID), ('Proxy', LPVOID), ('ProxyBypass', LPVOID)]


class AutoProxyOptions(ctypes.Structure):
    _fields_ = [('Flags', DWORD), ('AutoDetectFlags', DWORD), ('AutoConfigUrl', LPCWSTR), ('Reserved', LPVOID),
                ('ReservedSize', DWORD), ('AutoLogonIfChallenged', BOOL)]


class ProxyInfo(ctypes.Structure):
    _fields_ = [('AccessType', DWORD), ('Proxy', LPVOID), ('ProxyBypass', LPVOID)]


class SecHandle(ctypes.Structure):
    _fields_ = [('Lower', ctypes.c_size_t), ('Upper', ctypes.c_size_t)]


class SecBuffer(ctypes.Structure):
    _fields_ = [('Size', ULONG), ('Type', ULONG), ('Data', LPVOID)]


class SecBufferDesc(ctypes.Structure):
    _fields_ = [('Version', ULONG), ('Count', ULONG), ('Buffers', ctypes.POINTER(SecBuffer))]


def api(library, name, result, *arguments):
    function = getattr(library, name)
    function.restype = result
    function.argtypes = arguments
    return function


GetIEProxyConfig = api(winhttp, 'WinHttpGetIEProxyConfigForCurrentUser', BOOL, ctypes.POINTER(IEConfig))
WinHttpOpen = api(winhttp, 'WinHttpOpen', LPVOID, LPCWSTR, DWORD, LPCWSTR, LPCWSTR, DWORD)
WinHttpSetTimeouts = api(winhttp, 'WinHttpSetTimeouts', BOOL, LPVOID, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int)
GetProxyForUrl = api(winhttp, 'WinHttpGetProxyForUrl', BOOL, LPVOID, LPCWSTR, ctypes.POINTER(AutoProxyOptions),
                     ctypes.POINTER(ProxyInfo))
GlobalFree = api(kernel32, 'GlobalFree', LPVOID, LPVOID)
AcquireCredentialsHandle = api(secur32, 'AcquireCredentialsHandleW', ctypes.c_long, LPCWSTR, LPCWSTR, ULONG, LPVOID,
                               LPVOID, LPVOID, LPVOID, ctypes.POINTER(SecHandle), ctypes.POINTER(ctypes.c_longlong))
InitializeSecurityContext = api(secur32, 'InitializeSecurityContextW', ctypes.c_long, ctypes.POINTER(SecHandle),
                                ctypes.POINTER(SecHandle), LPCWSTR, ULONG, ULONG, ULONG, ctypes.POINTER(SecBufferDesc),
                                ULONG, ctypes.POINTER(SecHandle), ctypes.POINTER(SecBufferDesc), ctypes.POINTER(ULONG),
                                ctypes.POINTER(ctypes.c_longlong))
FreeCredentialsHandle = api(secur32, 'FreeCredentialsHandle', ctypes.c_long, ctypes.POINTER(SecHandle))
DeleteSecurityContext = api(secur32, 'DeleteSecurityContext', ctypes.c_long, ctypes.POINTER(SecHandle))
FreeContextBuffer = api(secur32, 'FreeContextBuffer', ctypes.c_long, LPVOID)

SECBUFFER_TOKEN = 2
SEC_I_CONTINUE_NEEDED = 0x00090312
session = None
contexts = {}


def take(pointer):
    """A string Windows allocated for the caller, which frees it."""
    if not pointer:
        return None
    value = ctypes.wstring_at(pointer)
    GlobalFree(pointer)
    return value


def policy(name):
    """A value of the Edge proxy policy. The machine's policy comes before the user's, as in Edge."""
    for root in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        try:
            with winreg.OpenKey(root, 'SOFTWARE\\Policies\\Microsoft\\Edge') as key:
                value = winreg.QueryValueEx(key, name)[0]
        except OSError:
            continue
        if isinstance(value, (str, int)):
            return str(value)
    return None


def config(request_id):
    settings = IEConfig()
    read = bool(GetIEProxyConfig(ctypes.byref(settings)))
    return {'id': request_id, 'read': read, 'autoDetect': bool(settings.AutoDetect),
            'autoConfigUrl': take(settings.AutoConfigUrl), 'proxy': take(settings.Proxy), 'bypass': take(settings.ProxyBypass),
            'edge': {'mode': policy('ProxyMode'), 'pacUrl': policy('ProxyPacUrl'), 'server': policy('ProxyServer'),
                     'bypass': policy('ProxyBypassList'), 'settings': policy('ProxySettings')}}


def auto(request_id, url, pac, detect):
    global session
    if not isinstance(url, str) or not isinstance(detect, bool) or not (pac is None or isinstance(pac, str)):
        raise TypeError('auto')
    if not session:
        # No proxy for the session itself: it only fetches and runs the PAC script.
        session = WinHttpOpen('OEP', 1, None, None, 0)
        if not session:
            return {'id': request_id, 'error': 'winhttp-%d' % ctypes.get_last_error()}
        WinHttpSetTimeouts(session, 4000, 4000, 4000, 4000)
    options = AutoProxyOptions()
    if pac:
        options.Flags |= 2
        options.AutoConfigUrl = pac
    if detect:
        # WPAD through DHCP and DNS.
        options.Flags |= 1
        options.AutoDetectFlags = 3
    options.AutoLogonIfChallenged = 1
    info = ProxyInfo()
    if not GetProxyForUrl(session, url, ctypes.byref(options), ctypes.byref(info)):
        return {'id': request_id, 'error': 'winhttp-%d' % ctypes.get_last_error()}
    proxies, bypass = take(info.Proxy), take(info.ProxyBypass)
    return {'id': request_id, 'list': proxies if info.AccessType == 3 else 'DIRECT', 'bypass': bypass}


def free(request_id, name):
    context = contexts.pop(name, None) if isinstance(name, str) else None
    if context:
        if context['started']:
            DeleteSecurityContext(ctypes.byref(context['handle']))
        FreeCredentialsHandle(ctypes.byref(context['credential']))
    return {'id': request_id, 'freed': True}


def auth(request_id, name, package, target, challenge):
    if not isinstance(name, str) or not (target is None or isinstance(target, str)):
        raise TypeError('auth')
    context = contexts.get(name)
    if not context:
        if package not in ('Negotiate', 'NTLM'):
            return {'id': request_id, 'error': 'package'}
        credential = SecHandle()
        # The current Windows user's own credentials, for outbound use.
        acquired = AcquireCredentialsHandle(None, package, 2, None, None, None, None, ctypes.byref(credential),
                                            ctypes.byref(ctypes.c_longlong()))
        if acquired != 0:
            return {'id': request_id, 'error': 'credentials-%08x' % (acquired & 0xFFFFFFFF)}
        context = contexts[name] = {'credential': credential, 'handle': SecHandle(), 'started': False}
    incoming = None
    if challenge:
        try:
            data = base64.b64decode(''.join(str(challenge).split()), validate=True)
        except ValueError:
            return {'id': request_id, 'error': 'challenge'}
        received = ctypes.create_string_buffer(data, len(data))
        token = SecBuffer(len(data), SECBUFFER_TOKEN, ctypes.cast(received, LPVOID))
        incoming = SecBufferDesc(0, 1, ctypes.pointer(token))
    produced = SecBuffer(0, SECBUFFER_TOKEN, None)
    outgoing = SecBufferDesc(0, 1, ctypes.pointer(produced))
    # ISC_REQ_ALLOCATE_MEMORY, native data representation.
    status = InitializeSecurityContext(ctypes.byref(context['credential']),
                                       ctypes.byref(context['handle']) if context['started'] else None, target, 0x100, 0,
                                       0x10, ctypes.byref(incoming) if incoming else None, 0,
                                       ctypes.byref(context['handle']), ctypes.byref(outgoing), ctypes.byref(ULONG(0)),
                                       ctypes.byref(ctypes.c_longlong())) & 0xFFFFFFFF
    if status not in (0, SEC_I_CONTINUE_NEEDED):
        return {'id': request_id, 'error': 'context-%08x' % status}
    context['started'] = True
    answer = ''
    if produced.Data:
        answer = base64.b64encode(ctypes.string_at(produced.Data, produced.Size)).decode('ascii')
        FreeContextBuffer(produced.Data)
    return {'id': request_id, 'token': answer, 'done': status == 0}


def answer(line):
    request_id = 0
    try:
        request = json.loads(line)
        request_id = int(request['id'])
        operation = request['op']
        if operation == 'config':
            return config(request_id)
        if operation == 'auto':
            return auto(request_id, request['url'], request['pac'], request['detect'])
        if operation == 'auth':
            return auth(request_id, request['ctx'], request['package'], request['target'], request['challenge'])
        if operation == 'free':
            return free(request_id, request['ctx'])
        return {'id': request_id, 'error': 'op'}
    except Exception:
        return {'id': request_id, 'error': 'helper'}


def write(reply):
    sys.stdout.buffer.write(json.dumps(reply, ensure_ascii=False, separators=(',', ':')).encode('utf-8') + b'\n')
    sys.stdout.buffer.flush()


def main():
    write({'ready': True})
    # The helper ends when the adapter closes its input.
    for line in sys.stdin.buffer:
        text = line.decode('utf-8', 'replace').strip()
        if text:
            write(answer(text))


if __name__ == '__main__':
    main()
