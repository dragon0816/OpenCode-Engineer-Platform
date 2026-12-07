"""Check Windows path components or expand DOS short names."""

import ctypes
import json
import os
import sys


SLASH = chr(92)
PREFIX = SLASH * 2 + "?" + SLASH
UNC_PREFIX = PREFIX + "UNC" + SLASH
INVALID_FILE_ATTRIBUTES = 0xFFFFFFFF
FILE_ATTRIBUTE_REPARSE_POINT = 0x400
UNAVAILABLE = 0x1000 | 0x40000 | 0x400000  # offline, recall on open, recall on data access
BATCH_INPUT_LIMIT = 1024 * 1024


def namespaced(path):
    return UNC_PREFIX + path[2:] if path.startswith(SLASH * 2) else PREFIX + path


attributes = ctypes.windll.kernel32.GetFileAttributesW
attributes.argtypes = [ctypes.c_wchar_p]
attributes.restype = ctypes.c_uint32


def hydrated_cloud(path, flags):
    if flags & UNAVAILABLE:
        return False
    if not flags & FILE_ATTRIBUTE_REPARSE_POINT:
        return True
    # WIN32_FIND_DATAW supplies the reparse tag without opening the file or hydrating it.
    class FindData(ctypes.Structure):
        _fields_ = [("attributes", ctypes.c_uint32), ("times", ctypes.c_uint32 * 6),
                    ("size", ctypes.c_uint32 * 2), ("tag", ctypes.c_uint32),
                    ("reserved", ctypes.c_uint32), ("name", ctypes.c_wchar * 260),
                    ("alternate", ctypes.c_wchar * 14)]

    find = ctypes.windll.kernel32.FindFirstFileW
    find.argtypes = [ctypes.c_wchar_p, ctypes.POINTER(FindData)]
    find.restype = ctypes.c_void_p
    data = FindData()
    handle = find(namespaced(path), ctypes.byref(data))
    if handle in (None, ctypes.c_void_p(-1).value):
        return False
    close = ctypes.windll.kernel32.FindClose
    close.argtypes = [ctypes.c_void_p]
    close(handle)
    return not data.attributes & UNAVAILABLE and data.tag & 0xFFFF0FFF == 0x9000001A


def check_ancestry(path, checked=None, cloud=False):
    if checked is None:
        checked = {}
    pending = []
    current = path
    while current not in checked:
        pending.append(current)
        parent = os.path.dirname(current)
        if parent == current:
            break
        current = parent
    safe = checked.get(current, True)
    for current in reversed(pending):
        if safe:
            result = attributes(namespaced(current))
            safe = result != INVALID_FILE_ATTRIBUTES and (
                hydrated_cloud(current, result) if cloud else not result & FILE_ATTRIBUTE_REPARSE_POINT)
        checked[current] = safe
    return checked[path]


def expand(path):
    long_name = ctypes.windll.kernel32.GetLongPathNameW
    long_name.argtypes = [ctypes.c_wchar_p, ctypes.c_wchar_p, ctypes.c_uint32]
    long_name.restype = ctypes.c_uint32
    buffer = ctypes.create_unicode_buffer(32768)
    if not 0 < long_name(namespaced(path), buffer, len(buffer)) < len(buffer):
        raise ValueError("Could not expand path")
    name = buffer.value
    return SLASH * 2 + name[len(UNC_PREFIX):] if name.startswith(UNC_PREFIX) else name.removeprefix(PREFIX)


def check_batch(project=False, cloud=False):
    data = sys.stdin.buffer.read(BATCH_INPUT_LIMIT + 1)
    if len(data) > BATCH_INPUT_LIMIT:
        sys.exit(1)
    paths = json.loads(data)
    if project:
        sys.path.insert(0, os.path.dirname(__file__))
        from windows_project import fixed_ntfs, verify_permissions
        request = paths
        paths = request["paths"]
        fixed_ntfs(request["root"])
        verify_permissions(request["root"], request["identity"], request["grant"])
    if not isinstance(paths, list) or not all(isinstance(path, str) and os.path.isabs(path) for path in paths):
        sys.exit(1)
    checked = {}
    sys.stdout.write("".join("1" if check_ancestry(path, checked, cloud) else "0" for path in paths))


if __name__ == "__main__":
    if sys.argv[1:] in (["--batch"], ["--helper-project"], ["--cloud"]):
        try:
            check_batch(sys.argv[1] == "--helper-project", sys.argv[1] == "--cloud")
        except (OSError, ValueError):
            sys.exit(1)
        sys.exit(0)
    path = sys.argv[1]
    if not check_ancestry(path):
        sys.exit(1)
    mode = sys.argv[2] if len(sys.argv) > 2 else None
    if mode == "local":
        drive_type = ctypes.windll.kernel32.GetDriveTypeW
        drive_type.argtypes = [ctypes.c_wchar_p]
        drive_type.restype = ctypes.c_uint32
        if drive_type(os.path.splitdrive(path)[0] + SLASH) not in (2, 3, 5, 6):
            sys.exit(1)
    elif mode == "expand":
        try:
            sys.stdout.buffer.write(expand(path).encode("utf-8"))
        except (OSError, ValueError):
            sys.exit(1)
