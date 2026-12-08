"""Check or mutate a file through pinned handles inside an owner-selected project."""

import base64
import ctypes as c
from ctypes import wintypes as w
from contextlib import ExitStack, contextmanager
from datetime import date
import hashlib
import json
import ntpath
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from windows_write import REPARSE, api, check, child, flush, inode, pinned, publish, publish_relative, rename, set_info, verify, win, write_file


FILE_LIMIT = 512 * 1024
PREVIEW_LIMITS = Path(__file__).resolve().parents[2] / "config" / "project-preview.json"
DIRECTORY_LIMIT = 2000
UNSAFE_PREVIEW_NAME = re.compile(
    r'^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$) *(?:\.|$)'
    r'|[<>:"\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|[ .]$', re.I)
read_file = api(win, "ReadFile", w.BOOL, w.HANDLE, c.c_void_p, w.DWORD, c.POINTER(w.DWORD), c.c_void_p)
seek = api(win, "SetFilePointerEx", w.BOOL, w.HANDLE, c.c_longlong, c.c_void_p, w.DWORD)
end_file = api(win, "SetEndOfFile", w.BOOL, w.HANDLE)
drive_type = api(win, "GetDriveTypeW", w.UINT, w.LPCWSTR)
dos_target = api(win, "QueryDosDeviceW", w.DWORD, w.LPCWSTR, w.LPWSTR, w.DWORD)
volume = api(win, "GetVolumeInformationW", w.BOOL, w.LPCWSTR, w.LPWSTR, w.DWORD, c.c_void_p, c.c_void_p,
             c.c_void_p, w.LPWSTR, w.DWORD)


advapi = c.WinDLL("advapi32", use_last_error=True)
get_security = api(advapi, "GetNamedSecurityInfoW", w.DWORD, w.LPCWSTR, c.c_int, w.DWORD, c.c_void_p,
                   c.c_void_p, c.POINTER(c.c_void_p), c.c_void_p, c.POINTER(c.c_void_p))
get_ace = api(advapi, "GetAce", w.BOOL, c.c_void_p, w.DWORD, c.POINTER(c.c_void_p))
sid_string = api(advapi, "ConvertSidToStringSidW", w.BOOL, c.c_void_p, c.POINTER(w.LPWSTR))
local_free = api(win, "LocalFree", c.c_void_p, c.c_void_p)


class AclFailure(ValueError):
    def __init__(self, kind, started=False):
        super().__init__(kind)
        self.kind = kind
        self.started = started


def fixed_ntfs(path):
    drive, _ = ntpath.splitdrive(path)
    target = c.create_unicode_buffer(4096)
    fs_name = c.create_unicode_buffer(32)
    if (not re.fullmatch(r"[A-Za-z]:", drive) or drive_type(drive + "\\") != 3
            or not dos_target(drive, target, len(target)) or not target.value.lower().startswith("\\device\\harddiskvolume")
            or not volume(drive + "\\", None, 0, None, None, None, fs_name, len(fs_name)) or fs_name.value != "NTFS"):
        raise AclFailure("not-ntfs")


def project_inode(identity):
    parts = identity.split(":")
    if len(parts) != 3 or not all(re.fullmatch(r"\d+", part) for part in parts):
        raise ValueError("Invalid directory identity")
    return int(parts[1])


def replace(root, expected, relative, request):
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*){0,15}", relative, re.I):
        raise ValueError("Invalid path")
    parts = relative.split("/")
    if any(part.lower().startswith(("staging-", ".git")) or part.endswith(".")
           or re.match(r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)", part, re.I) for part in parts):
        raise ValueError("Invalid path component")
    previous, after = request["before"], request["after"]
    # For a new file: how many of its deepest parent folders to create. For a removed file: how many of them to remove
    # again while they are empty. The adapter derives the number from the state recorded when the change was proposed.
    folders = request.get("folders", 0)
    data = base64.b64decode(after, validate=True) if after is not None else None
    if ((previous is not None and not re.fullmatch(r"[a-f0-9]{64}", previous))
            or (data is not None and len(data) > FILE_LIMIT)
            or type(folders) is not int or not 0 <= folders < len(parts)
            or folders and (previous is None) == (data is None)):
        raise ValueError("Invalid expected content")

    created = 0
    try:
        with ExitStack() as stack:
            parent = stack.enter_context(pinned(root, expected))
            directory = root
            parent_inode = expected
            for index, part in enumerate(parts[:-1]):
                # FILE_CREATE fails when the name exists: a folder that appeared since the proposal is a conflict, never
                # reused. A new folder gets the same name, type and reparse checks as an existing one.
                make = previous is None and index >= len(parts) - 1 - folders
                parent = stack.enter_context(child(parent, part, True, create=make))
                created += make
                directory = ntpath.join(directory, part)
                parent_inode = inode(verify(parent, directory, True, exact=True))
            name = parts[-1]
            if previous is None:
                if data is not None:
                    publish(directory, name, data, parent_inode, maximum=FILE_LIMIT, external=True)
                return
            removed = change_file(parent, ntpath.join(directory, name), name, previous, data)
    except BaseException:
        remove_empty_folders(root, expected, parts[:-1], created)
        raise
    if removed:
        remove_empty_folders(root, expected, parts[:-1], folders)


def change_file(parent, path, name, previous, data):
    """Replaces or removes an existing file after checking its content. True when the file was removed."""
    with child(parent, name, False, modify=True) as handle:
        info = verify(handle, path, False, exact=True)
        size = info.size_hi << 32 | info.size_lo
        if size > FILE_LIMIT:
            raise ValueError("File too large")
        buffer = c.create_string_buffer(max(size, 1))
        count = w.DWORD()
        check(read_file(handle, buffer, size, c.byref(count), None))
        if count.value != size or hashlib.sha256(buffer.raw[:size]).hexdigest() != previous:
            raise ValueError("File changed")
        if data is None:
            check(set_info(handle, 4, c.byref(w.BOOL(True)), c.sizeof(w.BOOL)))
            return True
        check(seek(handle, 0, None, 0))
        check(write_file(handle, data, len(data), c.byref(count), None))
        if count.value != len(data):
            raise ValueError("Incomplete write")
        check(end_file(handle))
        check(flush(handle))
        return False


def remove_empty_folders(root, expected, parents, count):
    """Removes up to `count` of the deepest `parents`, deepest first, and stops at the first one that is not empty."""
    for depth in range(len(parents), len(parents) - count, -1):
        try:
            with ExitStack() as stack:
                parent = stack.enter_context(pinned(root, expected))
                directory = root
                for part in parents[:depth - 1]:
                    parent = stack.enter_context(child(parent, part, True))
                    directory = ntpath.join(directory, part)
                    verify(parent, directory, True, exact=True)
                with child(parent, parents[depth - 1], True, modify=True) as folder:
                    verify(folder, ntpath.join(directory, parents[depth - 1]), True, exact=True)
                    # Windows refuses to delete a folder that is not empty, and one another program holds open.
                    check(set_info(folder, 4, c.byref(w.BOOL(True)), c.sizeof(w.BOOL)))
        except (OSError, ValueError):
            return


def file_parts(relative):
    parts = relative.split("/")
    if len(relative.encode("utf-16-le")) > 2048 or len(parts) > 32 or any(
        not part or len(part.encode("utf-16-le")) > 510 or UNSAFE_PREVIEW_NAME.search(part) for part in parts
    ):
        raise ValueError("Invalid preview path")
    return parts


@contextmanager
def project_parent(root, expected_inode, parts):
    with ExitStack() as stack:
        parent = stack.enter_context(pinned(root, expected_inode))
        directory = root
        for part in parts:
            parent = stack.enter_context(child(parent, part, True))
            directory = ntpath.join(directory, part)
            verify(parent, directory, True)
        yield parent, directory


def read_chunk(handle, data, length):
    count = w.DWORD()
    if length:
        check(read_file(handle, data, length, c.byref(count), None))
    if count.value != length:
        raise ValueError("Incomplete read")
    return data.raw[:length]


def memory_version(info):
    return ':'.join(map(str, (info.volume, inode(info), info.modified.dwHighDateTime, info.modified.dwLowDateTime)))


task_lines = re.compile(rb'[^\r\n]*(?:\r\n?|\n)|[^\r\n]+$')
# Match the whitespace and line terminators used by the TypeScript task parser.
task_space = r'[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'
task_text = rf'((?!{task_space})[^\r\n\u2028\u2029]+)'
task_trim = re.compile(rf'^{task_space}+|{task_space}+$')
task_session = re.compile(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}')
typed_task = re.compile(r'^- \[([\da-z_-]{1,80})\] \[(todo|doing|done|blocked)\] \[([\da-z_-]{1,80})\] '
                        rf'\[(\d{{4}}-\d{{2}}-\d{{2}})\] \[([\da-f-]+)\] {task_text}$', re.I | re.ASCII)
checkbox_task = re.compile(rf'^{task_space}*[-*] \[([ xX])\] (?:\[?([a-z][a-z\d_-]*-\d+)\]?[: ]+)?{task_text}$',
                           re.I | re.ASCII)


def task_status(line, item_limit):
    text = line.decode('utf-8', 'replace')
    typed = typed_task.fullmatch(text) if len(line) <= item_limit else None
    if (typed and typed[1][0].isalnum() and typed[3][0].isalnum()
            and (typed[5] == '-' or task_session.fullmatch(typed[5]))):
        try:
            # Python dates start at year 1. Leap year 2000 has the same calendar as ISO year 0000.
            date.fromisoformat('2000' + typed[4][4:] if typed[4].startswith('0000-') else typed[4])
            return typed[1].lower(), typed[2].lower()
        except ValueError:
            pass
    checkbox = checkbox_task.fullmatch(text)
    if checkbox:
        stable = re.sub(r'^([-*] )\[[ xX]\]', r'\1[ ]', task_trim.sub('', text))
        key = checkbox[2].lower() if checkbox[2] else 'task-' + hashlib.sha256(stable.encode('utf-8')).hexdigest()[:16]
        return key, 'todo' if checkbox[1] == ' ' else 'done'


def memory_tasks(handle, size, maximum, request, head, target=None):
    scan = request['scan']
    item_limit = request['item']
    ranges = [(0, size)] if size <= scan else [(0, scan // 2), (size - scan // 2, scan // 2)]
    rows = {}
    for start, length in ranges:
        check(seek(handle, start, None, 0))
        block = read_chunk(handle, c.create_string_buffer(length), length)
        for match in task_lines.finditer(block):
            if start and match.start() == 0 or start + length < size and match.end() == length:
                continue
            line = match[0].rstrip(b'\r\n')
            task = task_status(line, item_limit)
            if task and (target is None or task[0] == target):
                key, status = task
                rows.pop(key, None)
                rows[key] = (status, line, start + match.end() <= maximum)
    if target is not None:
        if target not in rows:
            return {'issue': 'size'} if size > scan else {'data': None}
        _, line, editable = rows[target]
        if len(line) > maximum:
            return {'issue': 'size'}
        return {'data': base64.b64encode(line).decode('ascii'), 'editable': editable and size <= scan}
    heading, _, rest = head.partition(b'\n')
    heading = heading[:maximum // 8].decode('utf-8', 'ignore').encode('utf-8')
    sample = bytearray(heading + b'\n')
    # Keep the most recent open rows first. Superseded rows never re-enter through the head notes.
    selected = []
    occupied = len(sample)
    for done in (False, True):
        for status, line, _ in reversed(rows.values()):
            if (status == 'done') == done and occupied + len(line) < maximum:
                selected.append(line)
                occupied += len(line) + 1
    sample.extend(b''.join(line + b'\n' for line in reversed(selected)))
    for line in rest.splitlines():
        if not task_status(line, item_limit) and len(sample) + len(line) < maximum:
            sample.extend(line + b'\n')
    return sample


def memory_sample(handle, size, maximum, request):
    mode = request['sample']
    buffer = c.create_string_buffer(maximum)
    if mode == 'tail':
        check(seek(handle, size - maximum, None, 0))
        return read_chunk(handle, buffer, maximum).partition(b'\n')[2]
    head = read_chunk(handle, buffer, maximum)
    head = head.rpartition(b'\n')[0] + b'\n' if b'\n' in head else head
    if mode != 'tasks':
        return head
    return memory_tasks(handle, size, maximum, request, head)


def memory_append(handle, info, size, request, data):
    offset = request['size']
    before = request['before']
    if not isinstance(offset, int) or not 0 <= offset <= size or size > offset + len(data):
        return {'issue': 'conflict'}
    version = memory_version(info)
    check(seek(handle, offset, None, 0))
    if size != offset:
        # Recover a committed or interrupted append without duplicating it.
        suffix = read_chunk(handle, c.create_string_buffer(size - offset), size - offset)
        if version.split(':')[:2] != before.split(':')[:2] or not data.startswith(suffix):
            return {'issue': 'conflict'}
        data = data[len(suffix):]
    elif version != before:
        return {'issue': 'conflict'}
    if data:
        count = w.DWORD()
        check(write_file(handle, data, len(data), c.byref(count), None))
        if count.value != len(data):
            raise ValueError('Incomplete append')
        check(flush(handle))
    return {}


def project_memory(root, expected, relative, request):
    operation = request['operation']
    guidance = operation == 'read' and relative in ('AGENTS.md', 'CLAUDE.md')
    if not guidance and not re.fullmatch(r'(?:\.oep|docs)/(?:HANDOFF\.md|TASKS\.md|DECISIONS\.md|PLAN\.md|ARCHITECTURE\.md|REQUIREMENTS\.md|'
                                         r'diffs\.json|documents\.json|transaction\.json|history(?:/(?:\d{4}-\d{2}|DECISIONS-\d{4})\.md)?)', relative):
        raise ValueError('Invalid project memory path')
    maximum = request.get('maximum', 0)
    if not isinstance(maximum, int) or not 0 <= maximum <= 256 * 1024 * 1024:
        raise ValueError('Invalid project memory size')
    with ExitStack() as stack:
        parent = stack.enter_context(pinned(root, expected))
        *parts, name = relative.split('/')
        directory = root
        try:
            for part in parts:
                try:
                    parent = stack.enter_context(child(parent, part, True))
                except FileNotFoundError:
                    if operation != 'write':
                        raise
                    parent = stack.enter_context(child(parent, part, True, create=True))
                directory = ntpath.join(directory, part)
                verify(parent, directory, True, exact=True)
            path = ntpath.join(directory, name)
            if operation == 'list' and name == 'history':
                with child(parent, name, True) as history:
                    verify(history, path, True, exact=True)
                    return {'names': sorted((name for name in os.listdir('\\\\?\\' + path)
                                             if re.fullmatch(r'(?:\d{4}-\d{2}|DECISIONS-\d{4})\.md', name)), reverse=True)}
            mutable = operation in ('append', 'quarantine')
            try:
                original = stack.enter_context(child(parent, name, False, read=not mutable, modify=mutable, replace=operation == 'write'))
            except FileNotFoundError:
                original = None
            before = None
            if original is not None:
                info = verify(original, path, False, exact=True)
                size = info.size_hi << 32 | info.size_lo
                if operation == 'quarantine':
                    if relative not in ('.oep/documents.json', '.oep/transaction.json'):
                        raise ValueError('Invalid quarantine path')
                    stamp = request['stamp']
                    if not re.fullmatch(r'\d+-[a-f0-9]{32}', stamp):
                        raise ValueError('Invalid quarantine timestamp')
                    rename(original, parent, name.removesuffix('.json') + '.corrupt-' + stamp + '.json')
                    return {}
                if operation == 'append':
                    if not relative.startswith('docs/') or not name.endswith('.md') or len(parts) != 1:
                        raise ValueError('Invalid append path')
                    data = base64.b64decode(request['data'], validate=True)
                    if len(data) > maximum:
                        return {'issue': 'size'}
                    return memory_append(original, info, size, request, data)
                if operation == 'contains':
                    token = request['id'].encode('ascii')
                    if not relative.endswith('/DECISIONS.md') or not re.fullmatch(rb'[a-z0-9][a-z0-9_-]*', token, re.I) or not maximum:
                        raise ValueError('Invalid decision lookup')
                    pattern = re.compile(rb'(?:^|\n)## \d{4}-\d{2}-\d{2} \xc2\xb7 ' + re.escape(token) + rb' \xc2\xb7 ', re.I)
                    buffer = c.create_string_buffer(maximum)
                    prefix = b''
                    left = size
                    while left:
                        length = min(left, maximum)
                        data = prefix + read_chunk(original, buffer, length)
                        if pattern.search(data):
                            return {'found': True}
                        prefix = data[-(len(token) + 32):]
                        left -= length
                    return {'found': False}
                if operation == 'task':
                    target = request['id']
                    if not relative.endswith('/TASKS.md') or not re.fullmatch(r'[a-z0-9][a-z0-9_-]*', target):
                        raise ValueError('Invalid task lookup')
                    result = memory_tasks(original, size, maximum, request, b'', target)
                    return {**result, 'version': memory_version(info)}
                if operation == 'read' and request.get('sample') and size > maximum:
                    sample = memory_sample(original, size, maximum, request)
                    return {'data': base64.b64encode(sample).decode('ascii'), 'size': size, 'version': memory_version(info), 'partial': True}
                if size > maximum:
                    return {'issue': 'size'}
                before = read_chunk(original, c.create_string_buffer(min(maximum, size)), size)
            if operation in ('read', 'task'):
                return ({'data': None} if before is None else
                        {'data': base64.b64encode(before).decode('ascii'), 'size': size, 'version': memory_version(info)})
            if operation == 'contains':
                return {'found': False}
            if operation == 'append':
                return {'issue': 'conflict'}
            if operation == 'quarantine':
                return {}
            if operation != 'write':
                raise ValueError('Invalid project memory operation')
            digest = None if before is None else hashlib.sha256(before).hexdigest()
            if digest != request['before']:
                return {'issue': 'conflict'}
            data = base64.b64decode(request['data'], validate=True)
            if len(data) > maximum:
                return {'issue': 'size'}

            def check_current():
                if original is not None:
                    with child(parent, name, False, read=True, replace=True) as current:
                        if inode(verify(current, path, False, exact=True)) != inode(info):
                            raise ValueError('Project memory changed')

            publish_relative(parent, directory, name, data, check_current, replace=original is not None)
            return {}
        except FileNotFoundError:
            if operation in ('read', 'task'):
                return {'data': None}
            if operation == 'list':
                return {'names': []}
            if operation == 'contains':
                return {'found': False}
            raise


def preview(root, expected_inode, relative):
    max_bytes = json.loads(PREVIEW_LIMITS.read_text("utf-8"))["maxBytes"]
    parts = file_parts(relative)
    with project_parent(root, expected_inode, parts[:-1]) as (parent, directory):
        path = ntpath.join(directory, parts[-1])
        with child(parent, parts[-1], False, read=True) as handle:
            info = verify(handle, path, False)
            size = info.size_hi << 32 | info.size_lo
            identity = ":".join(map(str, (info.volume, inode(info), size, info.created.dwHighDateTime,
                                          info.created.dwLowDateTime, info.modified.dwHighDateTime, info.modified.dwLowDateTime)))
            header = read_chunk(handle, c.create_string_buffer(32), min(size, 32)) if size <= max_bytes else b""
            print(json.dumps({"bytes": size, "identity": identity, "header": header.hex()}), flush=True)
            # Wait for adapter authorization and the requested byte interval without releasing the verified handles.
            request = json.load(sys.stdin)
            if request == "open":
                os.startfile(path, "open")
                return
            start, length = request
            if not 0 <= start <= size or not 0 <= length <= size - start or size > max_bytes:
                raise ValueError("Invalid preview interval")
            check(seek(handle, start, None, 0))
            buffer = c.create_string_buffer(min(length, 64 * 1024))
            while length:
                count = min(length, len(buffer))
                sys.stdout.buffer.write(read_chunk(handle, buffer, count))
                length -= count


def explore(root, expected_inode, request):
    relative = request["path"]
    with project_parent(root, expected_inode, file_parts(relative) if relative else []) as (_, directory):

        entries = []
        truncated = False
        # Each parent handle denies delete sharing while the directory is enumerated.
        with os.scandir("\\\\?\\" + directory) as children:
            for index, entry in enumerate(children):
                if index == DIRECTORY_LIMIT:
                    truncated = True
                    break
                name = entry.name
                relative_name = relative + "/" + name if relative else name
                try:
                    file_parts(relative_name)
                    info = entry.stat(follow_symlinks=False)
                except (OSError, ValueError):
                    continue
                if info.st_file_attributes & REPARSE:
                    continue
                if stat.S_ISDIR(info.st_mode):
                    kind = "directory"
                elif stat.S_ISREG(info.st_mode):
                    kind = "file"
                else:
                    continue
                item = {"name": name, "kind": kind}
                if kind == "file":
                    item["version"] = f"{info.st_ino}:{info.st_size}:{info.st_mtime_ns}:{info.st_ctime_ns}"
                entries.append(item)
        return {"kind": "directory", "entries": entries, "truncated": truncated}


def acl_timeout():
    # Removing inherited rules rewrites every entry below the folder, so a release may take minutes on a large tree.
    try:
        return min(max(int(os.environ.get("OEP_ACL_TIMEOUT_SECONDS", "8")), 1), 3600)
    except ValueError:
        return 8


def current_user_sid():
    open_token = api(advapi, "OpenProcessToken", w.BOOL, w.HANDLE, w.DWORD, c.POINTER(w.HANDLE))
    token_information = api(advapi, "GetTokenInformation", w.BOOL, w.HANDLE, c.c_int, c.c_void_p, w.DWORD, c.POINTER(w.DWORD))
    token = w.HANDLE()
    check(open_token(api(win, "GetCurrentProcess", w.HANDLE)(), 0x0008, c.byref(token)))
    try:
        # TokenUser: a pointer to the SID, followed by its attributes and the SID itself.
        data = c.create_string_buffer(256)
        check(token_information(token, 1, data, len(data), c.byref(w.DWORD(0))))
        text = w.LPWSTR()
        check(sid_string(c.c_void_p.from_buffer(data).value, c.byref(text)))
        try:
            return text.value
        finally:
            local_free(c.cast(text, c.c_void_p))
    finally:
        api(win, "CloseHandle", w.BOOL, w.HANDLE)(token)


def lower_invariant(text):
    """Lower case as .NET's ToLowerInvariant gives it, which named the profiles of existing projects."""
    if not text:
        return text
    lower = api(win, "LCMapStringEx", c.c_int, w.LPCWSTR, w.DWORD, w.LPCWSTR, c.c_int, w.LPWSTR, c.c_int,
                c.c_void_p, c.c_void_p, c.c_void_p)
    units = len(text.encode("utf-16-le")) // 2
    result = c.create_unicode_buffer(units + 1)
    # The invariant locale, LCMAP_LOWERCASE: one code unit for each code unit.
    if lower("", 0x100, text, units, result, units, None, None, None) != units:
        raise c.WinError(c.get_last_error())
    return result.value


def project_profile(path, identity):
    return hashlib.sha256((lower_invariant(path) + ":" + identity).encode("utf-8")).hexdigest()[:32]


def plan_permissions(path, identity):
    """
    Names the AppContainer profile of a project folder and the accounts its rules are for. Windows PowerShell used to
    compile C# with Add-Type for the one Windows call this needs, which company antivirus flags; it is made here.
    """
    import winreg
    helper = None
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, "SOFTWARE\\OEP\\ExternalHelper") as key:
            owner, candidate = winreg.QueryValueEx(key, "OwnerSid")[0], winreg.QueryValueEx(key, "HelperSid")[0]
        if (isinstance(owner, str) and isinstance(candidate, str) and owner.lower() == current_user_sid().lower()
                and re.search(r"^S-1-5-21-(?:[0-9]+-){3}[0-9]+$", candidate, re.I)):
            helper = candidate
    except OSError:
        pass  # No external-helper account is configured on this computer.
    profile = project_profile(path, identity)
    userenv = c.WinDLL("userenv", use_last_error=True)
    derive = api(userenv, "DeriveAppContainerSidFromAppContainerName", c.c_long, w.LPCWSTR, c.POINTER(c.c_void_p))
    sid = c.c_void_p()
    result = derive("OEP.Project." + profile, c.byref(sid))
    if result < 0:
        raise c.WinError(result & 0xFFFFFFFF)
    try:
        text = w.LPWSTR()
        check(sid_string(sid, c.byref(text)))
        try:
            runtime = text.value
        finally:
            local_free(c.cast(text, c.c_void_p))
    finally:
        api(advapi, "FreeSid", c.c_void_p, c.c_void_p)(sid)
    return {"profile": profile, "runtime_sid": runtime, "helper_sid": helper, "helper_access": None}


def contain_acl_child():
    # If the adapter stops this worker, stop its PowerShell child before startup recovery can change the same ACL.
    # The job handle is non-inheritable and Windows closes it when the worker exits.
    class BasicLimits(c.Structure):
        _fields_ = [("process_time", c.c_longlong), ("job_time", c.c_longlong), ("flags", w.DWORD),
                    ("min_ws", c.c_size_t), ("max_ws", c.c_size_t), ("active", w.DWORD),
                    ("affinity", c.c_size_t), ("priority", w.DWORD), ("scheduling", w.DWORD)]

    class ExtendedLimits(c.Structure):
        _fields_ = [("basic", BasicLimits), ("io", c.c_ulonglong * 6), ("memory", c.c_size_t * 4)]

    create = api(win, "CreateJobObjectW", w.HANDLE, c.c_void_p, w.LPCWSTR)
    set_limits = api(win, "SetInformationJobObject", w.BOOL, w.HANDLE, c.c_int, c.c_void_p, w.DWORD)
    assign = api(win, "AssignProcessToJobObject", w.BOOL, w.HANDLE, w.HANDLE)
    job = create(None, None)
    if job:
        limits = ExtendedLimits()
        limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not set_limits(job, 9, c.byref(limits), c.sizeof(limits)) or not assign(job, api(win, "GetCurrentProcess", w.HANDLE)()):
            # A host job can disallow nesting. In that case the script's mutex still serializes ACL writes.
            api(win, "CloseHandle", w.BOOL, w.HANDLE)(job)


def acl_script_failure(stderr):
    # The error record for a blocked -File uses the same category and ID on localized Windows.
    if (b"PSSecurityException" in stderr or b"ConstrainedLanguage" in stderr
            or b"SecurityError:" in stderr and b"ParentContainsErrorRecordException" in stderr
            and b"UnauthorizedAccess" in stderr):
        return "execution-policy"
    if b"OEP-ACL-CONFLICT" in stderr:
        return "acl-conflict"
    if b"OEP-ACL-BUSY" in stderr:
        return "busy"
    if b"OEP-ACL-DENIED" in stderr:
        return "acl-denied"
    return "worker-failed"


def permissions(operation, path, identity, request):
    if operation == "plan":
        with pinned(path, project_inode(identity)):
            return plan_permissions(path, identity)
    helper = Path(__file__).resolve().parents[2] / "scripts" / "windows" / "project-folder-acl.ps1"
    powershell = Path(os.environ["SystemRoot"]) / "System32" / "WindowsPowerShell" / "v1.0" / "powershell.exe"
    command = [str(powershell), "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned",
               "-File", str(helper), "-Operation", operation, "-ProjectPath", path, "-Identity", identity]
    with pinned(path, project_inode(identity)):
        contain_acl_child()
        try:
            response = subprocess.run(command, input=json.dumps(request).encode("ascii"), stdout=subprocess.PIPE,
                                      stderr=subprocess.PIPE, timeout=acl_timeout())
        except subprocess.TimeoutExpired as error:
            raise AclFailure("timeout", b"changing" in (error.stdout or b"")) from None
    if response.returncode:
        raise AclFailure(acl_script_failure(response.stderr), b"changing" in response.stdout)
    return {}


def verify_permissions(path, identity, grant):
    # Masks of the explicit deny and allow rules created by project-folder-acl.ps1.
    deny_write = 0xD0156
    read_execute = 0x200A9
    allow_read = read_execute | 0x100000  # Allow rules include Synchronize.
    runtime = grant["runtime_sid"]
    if not re.fullmatch(r"S-1-15-2-(?:[0-9]+-){6}[0-9]+", runtime):
        raise ValueError("Invalid runtime SID")
    required = {(runtime, 1, deny_write), (runtime, 0, allow_read)}
    if helper := grant.get("helper_sid"):
        access = grant.get("helper_access")
        if access not in ("read", "deny") or not re.fullmatch(r"S-1-5-21-(?:[0-9]+-){3}[0-9]+", helper):
            raise ValueError("Invalid helper grant")
        required.add((helper, 1, deny_write | read_execute if access == "deny" else deny_write))
        if access == "read":
            required.add((helper, 0, allow_read))

    dacl = c.c_void_p()
    descriptor = c.c_void_p()
    with pinned(path, project_inode(identity)):
        # SE_FILE_OBJECT, DACL_SECURITY_INFORMATION. The pinned handle prevents replacement during lookup.
        error = get_security("\\\\?\\" + path, 1, 4, None, None, c.byref(dacl), None, c.byref(descriptor))
        if error:
            raise c.WinError(error)
        try:
            count = w.WORD.from_address(dacl.value + 4).value if dacl.value else 0
            for index in range(count):
                entry = c.c_void_p()
                check(get_ace(dacl, index, c.byref(entry)))
                kind, flags = (c.c_ubyte * 2).from_address(entry.value)
                if kind not in (0, 1) or flags != 3:
                    continue  # Match only explicit allow/deny rules with both inheritance flags.
                mask = w.DWORD.from_address(entry.value + 4).value
                sid = w.LPWSTR()
                check(sid_string(entry.value + 8, c.byref(sid)))
                try:
                    required.discard((sid.value, kind, mask))
                finally:
                    local_free(c.cast(sid, c.c_void_p))
        finally:
            local_free(descriptor)
    if required:
        raise ValueError("A project permission changed")
    return {}


def folder_error_kind(error):
    if isinstance(error, AclFailure):
        return error.kind
    if isinstance(error, OSError):
        return {5: "acl-denied", 32: "busy", 33: "busy"}.get(getattr(error, "winerror", None), "worker-failed")
    return "changed"


def navigate(request):
    operation = request["operation"]
    path = request["path"]
    if operation in ("attributes", "expand"):
        from windows_probe import check_ancestry, expand
        try:
            if check_ancestry(path):
                return {"path": expand(path) if operation == "expand" else path}
        except (OSError, ValueError):
            pass
        return {"issue": "path"}
    if operation not in ("verify", "explore"):
        return {"issue": "request"}
    identity = request["identity"]
    try:
        fixed_ntfs(path)
        verify_permissions(path, identity, request["grant"])
    except (OSError, ValueError) as error:
        return {"issue": "acl", "reason": folder_error_kind(error)}
    if operation == "verify":
        return {"verified": True}
    try:
        return explore(path, project_inode(identity), {"path": request["relative"]})
    except (OSError, ValueError) as error:
        return {"issue": "entry", "reason": folder_error_kind(error)}


def serve_file_requests(mode):
    for line in sys.stdin.buffer:
        sequence = None
        try:
            frame = json.loads(line)
            if type(frame["id"]) is not int or frame["id"] <= 0:
                raise ValueError("Invalid request sequence")
            sequence = frame["id"]
            if mode == "navigation":
                result = navigate(frame["request"])
            else:
                path, identity, relative, request = frame["request"]
                fixed_ntfs(path)
                result = project_memory(path, project_inode(identity), relative, request)
        except (KeyError, OSError, TypeError, ValueError):
            result = {"issue": "request" if mode == "navigation" else "unavailable"}
        print(json.dumps({"id": sequence, "result": result}), flush=True)


if __name__ == "__main__":
    try:
        if len(sys.argv) == 2 and sys.argv[1] in ("navigation", "memory"):
            serve_file_requests(sys.argv[1])
            sys.exit(0)
        action, path, identity, *rest = sys.argv[1:]
        fixed_ntfs(path)
        if action == "validate" and not rest:
            with pinned(path, project_inode(identity)):
                print("{}")
        elif action == "verify" and not rest:
            print(json.dumps(verify_permissions(path, identity, json.load(sys.stdin)["old"])))
        elif action in ("plan", "change") and not rest:
            print(json.dumps(permissions(action, path, identity, json.load(sys.stdin))))
        elif action == "write" and len(rest) == 1:
            replace(path, project_inode(identity), rest[0], json.load(sys.stdin))
            print("{}")
        elif action == "preview" and len(rest) == 1:
            preview(path, project_inode(identity), rest[0])
        else:
            sys.exit(1)
    except AclFailure as error:
        print(f"oep-acl:{error.kind}:{int(error.started)}", file=sys.stderr)
        sys.exit(1)
    except OSError as error:
        print(f"oep-acl:{folder_error_kind(error)}:0", file=sys.stderr)
        sys.exit(1)
    except (ValueError, subprocess.SubprocessError):
        print("oep-acl:changed:0", file=sys.stderr)
        sys.exit(1)
