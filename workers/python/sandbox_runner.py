"""Run builder sandbox Python in the disposable AppContainer workspace.

The host stages inputs under workspace/input, collects workspace/output after the worker exits,
and enforces the Job limits (no network, one process, memory, CPU time and CPU rate).
"""

import contextlib
import io
import os
import shutil
import sys
import tempfile
import traceback
from pathlib import Path


PRINT_LIMIT = 64_000


class BoundedText(io.StringIO):
    truncated = False

    def __init__(self, limit=PRINT_LIMIT):
        super().__init__()
        self.limit = limit

    def write(self, text):
        remaining = self.limit - self.tell()
        if remaining > 0:
            super().write(text[:remaining])
        if len(text) > max(remaining, 0):
            self.truncated = True
        return len(text)


def run(request):
    package = Path(__file__).resolve().parent
    workspace = package.parent / "workspace"
    os.chdir(workspace)
    output = workspace / "output"
    probe = output / ".ready"
    probe.touch(exist_ok=False)
    probe.unlink()

    # output/ is the only writable folder. Libraries such as openpyxl need a temporary folder.
    scratch = output / ".oep-tmp"
    scratch.mkdir()
    tempfile.tempdir = str(scratch)
    os.environ["TEMP"] = os.environ["TMP"] = str(scratch)

    stdout = BoundedText()
    error = None
    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stdout):
        try:
            code = compile(request["code"], "sandbox.py", "exec")
            exec(code, {"__name__": "__main__", "__file__": str(workspace / "sandbox.py")})
        except SystemExit as stop:
            if stop.code not in (None, 0):
                error = "SystemExit: %s" % (stop.code,)
        except BaseException:  # Report the model's own errors so it can fix the script.
            error = "".join(traceback.format_exc(limit=6))[-4000:]
    sys.stdout.flush()
    shutil.rmtree(scratch, ignore_errors=True)
    return {"output": stdout.getvalue(), "truncated": stdout.truncated, "error": error}
