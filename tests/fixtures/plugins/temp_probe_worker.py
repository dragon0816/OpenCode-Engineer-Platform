"""A synthetic plugin worker that reports the folders it was given and whether it can create a file in its temp folder."""

import ctypes
import os


def run(value):
    seen = {name: os.environ.get(name, "") for name in ("LOCALAPPDATA", "TEMP", "TMP")}
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    create_file = kernel.CreateFileW
    create_file.argtypes = [ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p,
                            ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p]
    create_file.restype = ctypes.c_void_p
    # GENERIC_WRITE, CREATE_NEW: the same request as the bootstrap isolation probe.
    handle = create_file(os.path.join(seen["TEMP"], "oep-temp-probe"), 0x40000000, 0, None, 1, 0x80, None)
    if handle == ctypes.c_void_p(-1).value:
        seen["write"] = ctypes.get_last_error()
    else:
        kernel.CloseHandle.argtypes = [ctypes.c_void_p]
        kernel.CloseHandle(handle)
        seen["write"] = "written"
    return seen
