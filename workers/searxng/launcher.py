# OEP launcher for the bundled SearXNG (AGPL-3.0-or-later). SearXNG runs unmodified as a separate local process.
# The embeddable Python ignores PYTHONPATH, so this puts the pwd shim, SearXNG's dependencies and its source on
# sys.path. It watches OEP's process so SearXNG exits when OEP does, then starts searx.webapp.
import os
import runpy
import sys
import threading

here = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [os.path.join(here, 'shim'), os.path.join(here, 'site-packages'), here]


def watch_parent(pid):
    # Wait on the parent process handle. A stdin pipe would block SearXNG's own child processes on Windows.
    if os.name == 'nt':
        import ctypes
        kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
        kernel32.OpenProcess.restype = ctypes.c_void_p
        kernel32.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
        kernel32.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
        handle = kernel32.OpenProcess(0x00100000, 0, pid)  # SYNCHRONIZE
        if handle:
            kernel32.WaitForSingleObject(handle, 0xFFFFFFFF)
    else:
        import time
        while True:
            try:
                os.kill(pid, 0)
            except OSError:
                break
            time.sleep(1)
    os._exit(0)


parent = os.environ.get('SXNG_PARENT_PID', '')
if parent.isdigit():
    threading.Thread(target=watch_parent, args=(int(parent),), daemon=True).start()
sys.argv = ['searx.webapp']
runpy.run_module('searx.webapp', run_name='__main__', alter_sys=True)
