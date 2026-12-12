"""Windows Job operations for OEP, as calls from Python into kernel32.

OEP used to ship a small program of its own for this (oep-job-helper.exe) and, before that, compiled C# at run time.
Company antivirus quarantines an unsigned program and flags run-time compilation, so OEP now ships no program or
library of its own. This file runs on the Python that OEP already carries, which is signed by its publisher, and calls
the Windows system library directly through ctypes. Nothing is compiled and nothing is written to disk.

  probe                                                          prints PROBE_LINE: the helper can be started here
  members <job> [terminate]                                      prints the number of processes in a writer Job
  end <job> <processes>                                          ends single processes of a writer Job
  command <executable> <line> <owner> <stop> <writer> <permit>   runs a command in a Job, in the current directory
  terminal <node> <worker> <owner> <stop> <writer> <permit>      runs an interactive terminal's worker in a Job
  helper <executable> <line> <directory> [<owner> <writer> <permit>]   runs an external helper CLI
  helper-console <executable> <line> <directory>                      runs sign-in in a separate native console
  identity <pid>                                                 prints the creation time of a live process
  kb <owner> <created> <job> <executable> <line>                   runs Gitea in a Job for the verified owner process
  kb-drain <job>                                                  stops a previous Gitea Job and waits for its release

<line> is a command line as UTF-8 in Base64. "-" stands for an argument that is not given. `probe`, `members` and `end`
answer with exit code 0 and their output, or with exit code 1 for "cannot tell". A helper run answers 251 when the CLI
could not be started and 250 when processes it left could not be ended.

OEP_HELPER_HIDDEN_CONSOLE=1 in the environment of `helper-console` is for OEP's own tests only: the sign-in console is
created without a window, so a test run leaves nothing on the desktop. The adapter sets it only when a test asks for it,
and this wrapper removes it before the CLI starts.
"""
import binascii
import ctypes
import os
import sys
import time
from ctypes import wintypes

PROBE_LINE = 'OEP-JOB-HELPER 1'
# The line the wrapper of an interactive terminal writes to its error stream to name the processes in its Job.
MEMBERS_LINE = 'OEP-TERMINAL-MEMBERS'
# The longest request to end programs the wrapper takes, in characters. The adapter has the same number.
END_REQUEST_LIMIT = 4096

BOOL, DWORD, HANDLE, LPVOID, LPCWSTR, LPWSTR, WORD = (wintypes.BOOL, wintypes.DWORD, wintypes.HANDLE, wintypes.LPVOID,
                                                    wintypes.LPCWSTR, wintypes.LPWSTR, wintypes.WORD)
SIZE_T = ctypes.c_size_t
kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)

INFINITE = 0xFFFFFFFF
WAIT_OBJECT_0, WAIT_ABANDONED, WAIT_TIMEOUT = 0, 0x80, 258
ERROR_FILE_NOT_FOUND, ERROR_INVALID_PARAMETER, ERROR_ALREADY_EXISTS, ERROR_MORE_DATA = 2, 87, 183, 234
JOB_OBJECT_QUERY, JOB_OBJECT_TERMINATE = 0x0004, 0x0008
PROCESS_TERMINATE, PROCESS_QUERY_LIMITED_INFORMATION, SYNCHRONIZE = 0x0001, 0x1000, 0x00100000
JOB_LIST_ATTRIBUTE, HANDLE_LIST_ATTRIBUTE = 0x0002000D, 0x00020002
CREATE_SUSPENDED, CREATE_NO_WINDOW, EXTENDED_STARTUPINFO_PRESENT = 0x00000004, 0x08000000, 0x00080000
CREATE_NEW_CONSOLE = 0x00000010
STARTF_USESTDHANDLES = 0x100
HANDLE_FLAG_INHERIT = 1
KILL_ON_JOB_CLOSE = 0x2000
BASIC_ACCOUNTING, BASIC_PROCESS_ID_LIST, EXTENDED_LIMIT = 1, 3, 9
INVALID_HANDLE = HANDLE(-1).value


class BasicLimits(ctypes.Structure):
    _fields_ = [('ProcessTime', ctypes.c_longlong), ('JobTime', ctypes.c_longlong), ('Flags', DWORD),
                ('MinimumWorkingSet', SIZE_T), ('MaximumWorkingSet', SIZE_T), ('ActiveLimit', DWORD),
                ('Affinity', SIZE_T), ('PriorityClass', DWORD), ('SchedulingClass', DWORD)]


class ExtendedLimits(ctypes.Structure):
    _fields_ = [('Basic', BasicLimits), ('ReadOps', ctypes.c_ulonglong), ('WriteOps', ctypes.c_ulonglong),
                ('OtherOps', ctypes.c_ulonglong), ('ReadBytes', ctypes.c_ulonglong), ('WriteBytes', ctypes.c_ulonglong),
                ('OtherBytes', ctypes.c_ulonglong), ('ProcessMemory', SIZE_T), ('JobMemory', SIZE_T),
                ('PeakProcess', SIZE_T), ('PeakJob', SIZE_T)]


class Accounting(ctypes.Structure):
    _fields_ = [('UserTime', ctypes.c_longlong), ('KernelTime', ctypes.c_longlong),
                ('PeriodUserTime', ctypes.c_longlong), ('PeriodKernelTime', ctypes.c_longlong),
                ('PageFaults', DWORD), ('TotalProcesses', DWORD), ('ActiveProcesses', DWORD),
                ('TerminatedProcesses', DWORD)]


class StartupInfo(ctypes.Structure):
    _fields_ = [('Size', DWORD), ('Reserved', LPWSTR), ('Desktop', LPWSTR), ('Title', LPWSTR), ('X', DWORD),
                ('Y', DWORD), ('Width', DWORD), ('Height', DWORD), ('Columns', DWORD), ('Rows', DWORD),
                ('Fill', DWORD), ('Flags', DWORD), ('Show', WORD), ('ReservedSize', WORD), ('ReservedBytes', LPVOID),
                ('Input', HANDLE), ('Output', HANDLE), ('Error', HANDLE)]


class StartupInfoEx(ctypes.Structure):
    _fields_ = [('Startup', StartupInfo), ('Attributes', LPVOID)]


class ProcessInfo(ctypes.Structure):
    _fields_ = [('Process', HANDLE), ('Thread', HANDLE), ('ProcessId', DWORD), ('ThreadId', DWORD)]


def api(library, name, result, *arguments):
    function = getattr(library, name)
    function.restype = result
    function.argtypes = arguments
    return function


def activate_sign_in_console(process_id):
    # Borrow the console of the CLI just started in this Job. Detach so closing the window only affects its CLI.
    try:
        free_console = api(kernel32, 'FreeConsole', BOOL)
        # A hidden launcher may still have a console attachment even though it has no visible window.
        free_console()
        if not api(kernel32, 'AttachConsole', BOOL, DWORD)(process_id):
            return
        try:
            api(kernel32, 'SetConsoleTitleW', BOOL, LPCWSTR)('OEP - Antigravity sign-in')
            # Some terminal hosts do not provide a visible window handle. Windows also controls focus permission.
            window = api(kernel32, 'GetConsoleWindow', wintypes.HWND)()
            if window:
                user32 = ctypes.WinDLL('user32', use_last_error=True)
                api(user32, 'SetForegroundWindow', BOOL, wintypes.HWND)(window)
        finally:
            free_console()
    except (AttributeError, OSError):
        pass


CloseHandle = api(kernel32, 'CloseHandle', BOOL, HANDLE)
CreateJobObject = api(kernel32, 'CreateJobObjectW', HANDLE, LPVOID, LPCWSTR)
OpenJobObject = api(kernel32, 'OpenJobObjectW', HANDLE, DWORD, BOOL, LPCWSTR)
SetInformationJobObject = api(kernel32, 'SetInformationJobObject', BOOL, HANDLE, ctypes.c_int, LPVOID, DWORD)
QueryInformationJobObject = api(kernel32, 'QueryInformationJobObject', BOOL, HANDLE, ctypes.c_int, LPVOID, DWORD, LPVOID)
TerminateJobObject = api(kernel32, 'TerminateJobObject', BOOL, HANDLE, ctypes.c_uint)
AssignProcessToJobObject = api(kernel32, 'AssignProcessToJobObject', BOOL, HANDLE, HANDLE)
IsProcessInJob = api(kernel32, 'IsProcessInJob', BOOL, HANDLE, HANDLE, ctypes.POINTER(BOOL))
OpenProcess = api(kernel32, 'OpenProcess', HANDLE, DWORD, BOOL, DWORD)
GetCurrentProcess = api(kernel32, 'GetCurrentProcess', HANDLE)
GetProcessTimes = api(kernel32, 'GetProcessTimes', BOOL, HANDLE, *[ctypes.POINTER(ctypes.c_longlong)] * 4)
GetProcessId = api(kernel32, 'GetProcessId', DWORD, HANDLE)
QueryFullProcessImageName = api(kernel32, 'QueryFullProcessImageNameW', BOOL, HANDLE, DWORD, LPWSTR, ctypes.POINTER(DWORD))
TerminateProcess = api(kernel32, 'TerminateProcess', BOOL, HANDLE, ctypes.c_uint)
GetExitCodeProcess = api(kernel32, 'GetExitCodeProcess', BOOL, HANDLE, ctypes.POINTER(DWORD))
ResumeThread = api(kernel32, 'ResumeThread', DWORD, HANDLE)
WaitForSingleObject = api(kernel32, 'WaitForSingleObject', DWORD, HANDLE, DWORD)
WaitForMultipleObjects = api(kernel32, 'WaitForMultipleObjects', DWORD, DWORD, ctypes.POINTER(HANDLE), BOOL, DWORD)
GetStdHandle = api(kernel32, 'GetStdHandle', HANDLE, DWORD)
SetHandleInformation = api(kernel32, 'SetHandleInformation', BOOL, HANDLE, DWORD, DWORD)
ReadFile = api(kernel32, 'ReadFile', BOOL, HANDLE, LPVOID, DWORD, ctypes.POINTER(DWORD), LPVOID)
WriteFile = api(kernel32, 'WriteFile', BOOL, HANDLE, LPVOID, DWORD, ctypes.POINTER(DWORD), LPVOID)
CreateMutex = api(kernel32, 'CreateMutexW', HANDLE, LPVOID, BOOL, LPCWSTR)
ReleaseMutex = api(kernel32, 'ReleaseMutex', BOOL, HANDLE)
SetEnvironmentVariable = api(kernel32, 'SetEnvironmentVariableW', BOOL, LPCWSTR, LPCWSTR)
InitializeProcThreadAttributeList = api(kernel32, 'InitializeProcThreadAttributeList', BOOL, LPVOID, DWORD, DWORD,
                                        ctypes.POINTER(SIZE_T))
UpdateProcThreadAttribute = api(kernel32, 'UpdateProcThreadAttribute', BOOL, LPVOID, DWORD, SIZE_T, LPVOID, SIZE_T,
                                LPVOID, LPVOID)
DeleteProcThreadAttributeList = api(kernel32, 'DeleteProcThreadAttributeList', None, LPVOID)
CreateProcess = api(kernel32, 'CreateProcessW', BOOL, LPCWSTR, LPWSTR, LPVOID, LPVOID, BOOL, DWORD, LPVOID, LPCWSTR,
                    ctypes.POINTER(StartupInfoEx), ctypes.POINTER(ProcessInfo))


def failure(error=None):
    """The last Windows error as an exception. Its number is kept; no path or message of OEP's own is added."""
    return ctypes.WinError(ctypes.get_last_error() if error is None else error)


def standard_handles():
    return [GetStdHandle(DWORD(-10 & 0xFFFFFFFF)), GetStdHandle(DWORD(-11 & 0xFFFFFFFF)), GetStdHandle(DWORD(-12 & 0xFFFFFFFF))]


def created_at(process):
    """The creation time Windows recorded for a process, as a file time. It tells a process from a later one with its PID."""
    times = [ctypes.c_longlong() for _ in range(4)]
    if not GetProcessTimes(process, *[ctypes.byref(value) for value in times]):
        return None
    return times[0].value


def current_user_sid():
    """The SID of the account this process runs as, in its string form."""
    advapi32 = ctypes.WinDLL('advapi32', use_last_error=True)
    open_token = api(advapi32, 'OpenProcessToken', BOOL, HANDLE, DWORD, ctypes.POINTER(HANDLE))
    information = api(advapi32, 'GetTokenInformation', BOOL, HANDLE, ctypes.c_int, LPVOID, DWORD, ctypes.POINTER(DWORD))
    to_string = api(advapi32, 'ConvertSidToStringSidW', BOOL, LPVOID, ctypes.POINTER(LPWSTR))
    local_free = api(kernel32, 'LocalFree', LPVOID, LPVOID)
    token = HANDLE()
    if not open_token(GetCurrentProcess(), 0x0008, ctypes.byref(token)):
        raise failure()
    try:
        # TokenUser: a pointer to the SID, followed by its attributes and the SID itself.
        data = ctypes.create_string_buffer(256)
        if not information(token, 1, data, len(data), ctypes.byref(DWORD(0))):
            raise failure()
        text = LPWSTR()
        if not to_string(LPVOID.from_buffer(data).value, ctypes.byref(text)):
            raise failure()
        try:
            return text.value
        finally:
            local_free(ctypes.cast(text, LPVOID))
    finally:
        CloseHandle(token)


def take_mutex(name):
    """A named mutex if this process got it at once, None when another process holds it. Released when it is closed."""
    mutex = CreateMutex(None, False, name)
    if not mutex:
        raise failure()
    # A mutex whose owner ended without releasing it belongs to the caller now.
    if WaitForSingleObject(mutex, 0) in (WAIT_OBJECT_0, WAIT_ABANDONED):
        return mutex
    CloseHandle(mutex)
    return None


def release_mutex(mutex):
    ReleaseMutex(mutex)
    CloseHandle(mutex)


def has_exited(process):
    return WaitForSingleObject(process, 0) == WAIT_OBJECT_0


def open_owner(process_id):
    """A handle of the process that started this wrapper. While it is open the PID cannot go to another process."""
    owner = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, False, process_id)
    if not owner:
        raise failure()
    return owner


class Attributes:
    """A process attribute list. The values are kept alive here until the process has been created."""

    def __init__(self, count):
        size = SIZE_T(0)
        InitializeProcThreadAttributeList(None, count, 0, ctypes.byref(size))
        if not size.value:
            raise failure()
        self.buffer = ctypes.create_string_buffer(size.value)
        if not InitializeProcThreadAttributeList(self.buffer, count, 0, ctypes.byref(size)):
            raise failure()
        self.values = []

    def add(self, kind, value):
        self.values.append(value)
        if not UpdateProcThreadAttribute(self.buffer, 0, kind, ctypes.byref(value), ctypes.sizeof(value), None, None):
            raise failure()

    def close(self):
        DeleteProcThreadAttributeList(self.buffer)


def create_process(executable, command_line, directory, attributes, flags, inherit, standard=None):
    """Starts a process with this process's token and environment. The caller closes both returned handles."""
    startup = StartupInfoEx()
    startup.Startup.Size = ctypes.sizeof(StartupInfoEx)
    if standard:
        startup.Startup.Flags = STARTF_USESTDHANDLES
        startup.Startup.Input, startup.Startup.Output, startup.Startup.Error = standard
    startup.Attributes = ctypes.cast(attributes.buffer, LPVOID)
    process = ProcessInfo()
    # CreateProcess may write to the command line, so it gets a buffer of its own.
    command = ctypes.create_unicode_buffer(command_line)
    if not CreateProcess(executable, command, None, None, inherit, flags | EXTENDED_STARTUPINFO_PRESENT, None, directory,
                         ctypes.byref(startup), ctypes.byref(process)):
        raise failure()
    return process


class Job:
    """A Job whose processes Windows ends when the last handle of the Job closes, which is when this wrapper ends."""

    def __init__(self, name=None, limits=None):
        ctypes.set_last_error(0)
        self.handle = CreateJobObject(None, name)
        error = ctypes.get_last_error()
        if not self.handle:
            raise failure(error)
        try:
            # A named Job is this wrapper's alone: one that exists already belongs to another wrapper.
            if name is not None and error == ERROR_ALREADY_EXISTS:
                raise failure(error)
            self.limit(limits or ExtendedLimits())
        except BaseException:
            self.close()
            raise

    def limit(self, limits):
        limits.Basic.Flags |= KILL_ON_JOB_CLOSE
        if not SetInformationJobObject(self.handle, EXTENDED_LIMIT, ctypes.byref(limits), ctypes.sizeof(limits)):
            raise failure()

    def close(self):
        if self.handle:
            CloseHandle(self.handle)
            self.handle = None

    def attributes(self, count=1):
        attributes = Attributes(count)
        try:
            attributes.add(JOB_LIST_ATTRIBUTE, HANDLE(self.handle))
        except BaseException:
            attributes.close()
            raise
        return attributes

    def start(self, executable, script, directory, resume=True):
        """Starts `executable script` in the Job without this wrapper's handles. Returns its open process handle and PID."""
        attributes = self.attributes()
        try:
            process = create_process(executable, '"' + executable + '" "' + script + '"', directory, attributes,
                                     CREATE_SUSPENDED | CREATE_NO_WINDOW, False)
        finally:
            attributes.close()
        try:
            if resume and ResumeThread(process.Thread) == 0xFFFFFFFF:
                error = ctypes.get_last_error()
                TerminateProcess(process.Process, 1)
                raise failure(error)
        except BaseException:
            CloseHandle(process.Process)
            raise
        finally:
            CloseHandle(process.Thread)
        return process.Process, process.ProcessId

    def start_terminal_process(self, executable, command_line, folder):
        """Starts a process in the Job that reads and writes this wrapper's own standard handles, and no other handle."""
        attributes = self.attributes(2)
        try:
            handles = standard_handles()
            for handle in handles:
                if not SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT):
                    raise failure()
            attributes.add(HANDLE_LIST_ATTRIBUTE, (HANDLE * 3)(*handles))
            process = create_process(executable, command_line, folder, attributes, CREATE_NO_WINDOW, True, handles)
        finally:
            attributes.close()
        CloseHandle(process.Thread)
        return process.Process

    def run_inherited(self, executable, command_line, directory, console=False):
        """
        Starts an external helper CLI inside this Job with the caller's own token, environment and standard handles,
        and waits for it to end. The Job does not restrict the CLI; it only lets the caller end every process the CLI
        started.
        """
        handles = () if console else standard_handles()
        # Tests only: a separate console without a window. The CLI must not see the request.
        hidden = console and os.environ.get('OEP_HELPER_HIDDEN_CONSOLE') == '1'
        if 'OEP_HELPER_HIDDEN_CONSOLE' in os.environ:
            os.environ.pop('OEP_HELPER_HIDDEN_CONSOLE', None)
            SetEnvironmentVariable('OEP_HELPER_HIDDEN_CONSOLE', None)
        if os.environ.get('OEP_HELPER_RELEASE_BYTE') == '1':
            # The adapter releases the CLI with one byte once it knows this wrapper. The CLI must not see the request.
            os.environ.pop('OEP_HELPER_RELEASE_BYTE', None)
            SetEnvironmentVariable('OEP_HELPER_RELEASE_BYTE', None)
            release = ctypes.create_string_buffer(1)
            read = DWORD(0)
            if not ReadFile(handles[0], release, 1, ctypes.byref(read), None) or read.value != 1 or release.raw != b'1':
                return 251
        for handle in handles:
            if handle and handle != INVALID_HANDLE:
                SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)
        attributes = self.attributes()
        try:
            # CREATE_NO_WINDOW alone still gives a console app a console of its own, but no window and no terminal tab.
            window = CREATE_NEW_CONSOLE if console and not hidden else CREATE_NO_WINDOW
            process = create_process(executable, command_line, directory, attributes, CREATE_SUSPENDED | window,
                                     not console, None if console else handles)
        finally:
            attributes.close()
        try:
            if ResumeThread(process.Thread) == 0xFFFFFFFF:
                error = ctypes.get_last_error()
                TerminateProcess(process.Process, 1)
                raise failure(error)
            if console and not hidden:
                activate_sign_in_console(process.ProcessId)
            WaitForSingleObject(process.Process, INFINITE)
            code = DWORD(0)
            if not GetExitCodeProcess(process.Process, ctypes.byref(code)):
                raise failure()
            return code.value
        finally:
            CloseHandle(process.Thread)
            CloseHandle(process.Process)

    def accounting(self):
        return job_accounting(self.handle)

    def members(self):
        """The PIDs in the Job. Fails when the list is incomplete, so a caller never checks membership against part of it."""
        size = 8 + 32 * ctypes.sizeof(SIZE_T)
        data = ctypes.create_string_buffer(size)
        if not QueryInformationJobObject(self.handle, BASIC_PROCESS_ID_LIST, data, size, None):
            raise failure()
        assigned, listed = DWORD.from_buffer(data, 0).value, DWORD.from_buffer(data, 4).value
        if listed > 32 or listed != assigned:
            raise RuntimeError('Incomplete job membership')
        return [SIZE_T.from_buffer(data, 8 + index * ctypes.sizeof(SIZE_T)).value & 0xFFFFFFFF for index in range(listed)]

    def member_identities(self):
        """
        The Job's live processes as "PID:creation time:image name" entries in ascending PID order, separated by "|" (no
        file name holds that character or a colon). The creation time tells a process from a later one that received
        its PID. A process that cannot be asked is listed with time 0, which the adapter never takes for a process it
        already knows. The name is the program's file name without its folder, empty when it is unknown.
        """
        capacity = 64
        while True:
            size = 8 + capacity * ctypes.sizeof(SIZE_T)
            data = ctypes.create_string_buffer(size)
            if not QueryInformationJobObject(self.handle, BASIC_PROCESS_ID_LIST, data, size, None):
                error = ctypes.get_last_error()
                if error != ERROR_MORE_DATA:
                    raise failure(error)
                capacity = max(capacity * 2, DWORD.from_buffer(data, 0).value + 16)
                continue
            assigned, listed = DWORD.from_buffer(data, 0).value, DWORD.from_buffer(data, 4).value
            if listed < assigned:
                capacity = assigned + 16
                continue
            ids = sorted(SIZE_T.from_buffer(data, 8 + index * ctypes.sizeof(SIZE_T)).value & 0xFFFFFFFF
                         for index in range(listed))
            members = []
            for process_id in ids:
                created, name = 0, ''
                process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, process_id)
                if not process:
                    # The process ended after the list was read.
                    if ctypes.get_last_error() == ERROR_INVALID_PARAMETER:
                        continue
                else:
                    try:
                        created = created_at(process) or 0
                        image = ctypes.create_unicode_buffer(1024)
                        length = DWORD(1024)
                        if QueryFullProcessImageName(process, 0, image, ctypes.byref(length)):
                            name = image.value.replace('/', '\\').rsplit('\\', 1)[-1].rsplit(':', 1)[-1]
                    finally:
                        CloseHandle(process)
                members.append('%d:%d:%s' % (process_id, created, name))
            return '|'.join(members)

    def terminate_and_wait(self, milliseconds):
        """Ends every process in the Job and waits until none is left; `milliseconds` < 0 waits without a limit."""
        if not TerminateJobObject(self.handle, 1):
            raise failure()
        started = time.monotonic()
        while True:
            state = self.accounting()
            if state.ActiveProcesses == 0 or (milliseconds >= 0 and (time.monotonic() - started) * 1000 >= milliseconds):
                return state.TotalProcesses, state.ActiveProcesses
            time.sleep(0.02)


def job_accounting(handle):
    state = Accounting()
    if not QueryInformationJobObject(handle, BASIC_ACCOUNTING, ctypes.byref(state), ctypes.sizeof(state), None):
        raise failure()
    return state


def writer_name(writer):
    """The name of a writer's Job. The identifier must be a UUID, so nothing else can be put into an object name."""
    parts = writer.split('-')
    if [len(part) for part in parts] != [8, 4, 4, 4, 12] or not all(c in '0123456789abcdefABCDEF' for c in ''.join(parts)):
        raise ValueError('writer')
    return 'Local\\OEP.Writer.' + writer.lower()


def with_writer_gate(writer, operation):
    """
    Serializes startup with observation. Once the adapter revokes the permit, a zero count cannot be followed by a late
    process creation by a wrapper that was paused or still loading.
    """
    if not writer:
        return operation()
    gate = CreateMutex(None, False, writer_name(writer) + '.Launch')
    if not gate:
        raise failure()
    try:
        # An abandoned gate belongs to the current caller now.
        if WaitForSingleObject(gate, INFINITE) not in (WAIT_OBJECT_0, WAIT_ABANDONED):
            raise failure()
        try:
            return operation()
        finally:
            ReleaseMutex(gate)
    finally:
        CloseHandle(gate)


def with_extension(path, extension):
    return os.path.splitext(path)[0] + extension


def consume_launch_permit(permit):
    """
    The adapter revokes a permit by renaming it, and this wrapper consumes it the same way, so whichever rename comes
    first decides whether anything may start. A consumed permit names this wrapper (PID and start time), which lets the
    adapter find it on a machine where it cannot inspect the Job.
    """
    launch = with_extension(permit, '.launch')
    try:
        os.rename(permit, launch)
    except OSError:
        return False
    with open(launch, 'w', encoding='ascii', newline='') as file:
        file.write('%d %d' % (os.getpid(), created_at(GetCurrentProcess())))
    return True


def open_writer_job(writer, access):
    """The named Job of a writer, or None when there is no such Job."""
    handle = OpenJobObject(access, False, writer_name(writer))
    if not handle:
        error = ctypes.get_last_error()
        if error == ERROR_FILE_NOT_FOUND:
            return None
        raise failure(error)
    return handle


def writer_members(writer, stop):
    def count():
        handle = open_writer_job(writer, JOB_OBJECT_QUERY | (JOB_OBJECT_TERMINATE if stop else 0))
        if not handle:
            return 0
        try:
            active = job_accounting(handle).ActiveProcesses
            if not stop or active == 0:
                return active
            if not TerminateJobObject(handle, 1):
                error = ctypes.get_last_error()
                if job_accounting(handle).ActiveProcesses == 0:
                    return 0
                raise failure(error)
            started = time.monotonic()
            while True:
                active = job_accounting(handle).ActiveProcesses
                if active == 0 or time.monotonic() - started >= 10:
                    return active
                time.sleep(0.02)
        finally:
            CloseHandle(handle)
    return with_writer_gate(writer, count)


def end_writer_processes(writer, processes):
    """
    Ends single processes of a writer Job and leaves the rest of the Job running: the programs an interactive terminal
    started, without its shell. `processes` lists them as "PID:creation time", separated by commas, as the wrapper
    reported them. A process is ended only through a handle that was first used to verify it: its creation time is the
    reported one, so it is not a later process that received the PID, and Windows confirms that it is a member of this
    named Job, so it is never a process OEP did not start. Returns how many were ended.
    """
    job = open_writer_job(writer, JOB_OBJECT_QUERY)
    if not job:
        return 0
    try:
        ended = 0
        for entry in processes.split(','):
            parts = entry.split(':')
            if len(parts) != 2 or not all(part.isascii() and part.isdigit() and len(part) <= 19 for part in parts):
                continue
            process_id, expected = int(parts[0]), int(parts[1])
            if process_id > 0xFFFFFFFF or expected <= 0:
                continue
            process = OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, False, process_id)
            if not process:
                continue
            try:
                if created_at(process) != expected:
                    continue
                member = BOOL(False)
                if not IsProcessInJob(process, job, ctypes.byref(member)) or not member.value:
                    continue
                if TerminateProcess(process, 1):
                    ended += 1
            finally:
                CloseHandle(process)
        return ended
    finally:
        CloseHandle(job)


def end_requested(writer, request):
    """
    The adapter asks this wrapper to end single programs of its Job by writing their list ("PID:creation time",
    separated by commas) to a file next to the launch permit. The wrapper looks every 100 ms, so the programs end at
    once. Each process is verified exactly as in end_writer_processes, so the file can name nothing but members of this
    Job. Taking the file away is the wrapper's answer: the adapter sees that the request was read. The next report
    shows what is left. A request that is longer than the adapter ever writes is left where it is, so the adapter does
    not take it for answered and ends the programs the other way.
    """
    try:
        if os.stat(request).st_size > END_REQUEST_LIMIT:
            return
        with open(request, 'r', encoding='utf-8-sig', newline='') as file:
            listed = file.read()
        if len(listed) > END_REQUEST_LIMIT:
            return
        os.remove(request)
    except (OSError, ValueError):
        return
    try:
        end_writer_processes(writer, listed)
    except OSError:
        pass  # The report that follows still lists what could not be ended.


class MemberReport:
    """
    Reports the Job's processes on the wrapper's error stream when they change, and twice a second otherwise so the
    adapter can tell a current report from a stale one. "?" stands for a report that could not be made.
    """

    def __init__(self, job):
        self.job = job
        self.stream = standard_handles()[2]
        self.last = None
        self.written = time.monotonic()

    def write(self):
        try:
            members = self.job.member_identities()
        except OSError:
            members = '?'
        if members == self.last and time.monotonic() - self.written < 0.5:
            return
        line = (MEMBERS_LINE + ' ' + members + '\n').encode('utf-8')
        WriteFile(self.stream, line, len(line), ctypes.byref(DWORD(0)), None)
        self.last = members
        self.written = time.monotonic()


def run_terminal(executable, command_line, folder, owner_process, stop_file, writer, permit, report_members,
                 service=None, owner_created=None):
    """
    Runs one process in a Job until it ends, the owner ends or the stop file appears, and then ends the whole Job.
    In a writer's Job nothing starts without the launch permit. Returns the process's exit code, or 1.
    """
    stopped = lambda: bool(stop_file) and os.path.exists(stop_file)
    owner = open_owner(owner_process)
    job = None
    try:
        if owner_created is not None and created_at(owner) != owner_created:
            return 1
        job = Job(writer_name(writer or service) if writer or service else None)
        def start():
            if has_exited(owner) or stopped() or (writer and not consume_launch_permit(permit)):
                return None
            return job.start_terminal_process(executable, command_line, folder)
        worker = with_writer_gate(writer, start)
        if not worker:
            return 1
        try:
            if service:
                sys.stderr.write('OEP-KB-GITEA-PID %d\n' % GetProcessId(worker))
                sys.stderr.flush()
            exits = (HANDLE * 2)(owner, worker)
            report = MemberReport(job) if report_members else None
            # Only an interactive terminal takes requests to end single programs of its Job.
            end_request = with_extension(permit, '.end') if report_members and permit else None
            while True:
                if end_request:
                    end_requested(writer, end_request)
                if report:
                    report.write()
                reason = WaitForMultipleObjects(2, exits, False, 100)
                if reason != WAIT_TIMEOUT or stopped():
                    break
            code = DWORD(0)
            return code.value if reason == WAIT_OBJECT_0 + 1 and GetExitCodeProcess(worker, ctypes.byref(code)) else 1
        finally:
            try:
                job.terminate_and_wait(-1)
            finally:
                CloseHandle(worker)
    finally:
        if job:
            job.close()
        CloseHandle(owner)


def given(value):
    return None if value == '-' else value


def line(encoded):
    return binascii.a2b_base64(encoded.encode('ascii'), strict_mode=True).decode('utf-8')


def leave(code):
    """Ends this process with a Windows exit code, which may be any 32-bit value."""
    sys.stdout.flush()
    sys.stderr.flush()
    code &= 0xFFFFFFFF
    os._exit(code - 0x100000000 if code >= 0x80000000 else code)


def main(arguments):
    mode = arguments[0] if arguments else ''
    try:
        # A Python that a virtual environment started names its starter here; a program OEP runs must not inherit it.
        os.environ.pop('__PYVENV_LAUNCHER__', None)
        count = len(arguments)
        if mode == 'probe' and count == 1:
            sys.stdout.write(PROBE_LINE + '\n')
            return 0
        if mode == 'identity' and count == 2:
            process = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, False, int(arguments[1]))
            if not process:
                if ctypes.get_last_error() == ERROR_INVALID_PARAMETER:
                    return 0
                raise failure()
            try:
                if not has_exited(process):
                    timestamp = created_at(process)
                    if timestamp is None:
                        raise failure()
                    sys.stdout.write('%d\n' % timestamp)
                return 0
            finally:
                CloseHandle(process)
        if mode == 'kb' and count == 6:
            executable = arguments[4]
            return run_terminal(executable, line(arguments[5]), os.getcwd(), int(arguments[1]),
                                None, None, None, False, given(arguments[3]), int(arguments[2]))
        if mode == 'kb-drain' and count == 2:
            if writer_members(arguments[1], True):
                return 1
            deadline = time.monotonic() + 3
            while time.monotonic() < deadline:
                handle = open_writer_job(arguments[1], JOB_OBJECT_QUERY)
                if not handle:
                    return 0
                CloseHandle(handle)
                time.sleep(0.02)
            return 1
        if mode == 'members' and (count == 2 or count == 3 and arguments[2] == 'terminate'):
            sys.stdout.write('%d\n' % writer_members(arguments[1], count == 3))
            return 0
        if mode == 'end' and count == 3:
            sys.stdout.write('%d\n' % end_writer_processes(arguments[1], arguments[2]))
            return 0
        if mode == 'command' and count == 7:
            return run_terminal(arguments[1], line(arguments[2]), os.getcwd(), int(arguments[3]), given(arguments[4]),
                                given(arguments[5]), given(arguments[6]), False)
        if mode == 'terminal' and count == 7:
            # Only an interactive terminal in a writer Job reports its processes: the adapter holds the project folder
            # for it while the Job runs more than the idle shell.
            writer = given(arguments[5])
            code = run_terminal(arguments[1], '"' + arguments[1] + '" "' + arguments[2] + '"', os.getcwd(),
                                int(arguments[3]), given(arguments[4]), writer, given(arguments[6]), bool(writer))
            return 0 if code == 0 else 1
        if mode not in ('helper', 'helper-console') or count not in ((4,) if mode == 'helper-console' else (4, 7)):
            return 251 if mode in ('helper', 'helper-console') else 1
        command_line = line(arguments[2])
        if count == 7:
            return min(run_terminal(arguments[1], command_line, arguments[3], int(arguments[4]), None, arguments[5],
                                    arguments[6], False) & 0xFFFFFFFF, 249)
        job = Job()
        try:
            code = job.run_inherited(arguments[1], command_line, arguments[3], mode == 'helper-console')
            return min(code, 249) if job.terminate_and_wait(10000)[1] == 0 else 250
        finally:
            job.close()
    # The same answers as before: 251 from a helper run that could not start, 1 from the others.
    except BaseException:
        return 251 if mode in ('helper', 'helper-console') else 1


if __name__ == '__main__':
    leave(main(sys.argv[1:]))
