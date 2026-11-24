"""Execute reviewed Python in the disposable workflow workspace."""

import base64
import contextlib
import io
import json
import os
from pathlib import Path


OUTPUT_LIMIT = 64 * 1024
PRINT_LIMIT = 12_000


class BoundedText(io.StringIO):
    def write(self, text):
        remaining = PRINT_LIMIT - self.tell()
        if remaining > 0:
            super().write(text[:remaining])
        return len(text)


def run(script):
    from oep_plugin import call

    package = Path(__file__).resolve().parent
    workspace = package.parent / "workspace"
    os.chdir(workspace)
    os.environ["AEP_WORKFLOW_PARAMS"] = str(package / "parameters.json")
    # Exercise the same low-privilege directory used to collect the results.
    output = workspace / "output"
    probe = output / ".ready"
    probe.touch(exist_ok=False)
    probe.unlink()

    stdout = BoundedText()
    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stdout):
        exec(compile(script, "workflow.py", "exec"), {"__name__": "__main__", "__file__": "workflow.py"})

    count = 0
    total = 0
    for file in sorted(output.iterdir()):
        if file.is_symlink() or not file.is_file() or file.stat().st_nlink != 1:
            raise ValueError("Unsupported output")
        count += 1
        size = file.stat().st_size
        total += size
        if count > 8 or total > OUTPUT_LIMIT:
            raise ValueError("Output limit exceeded")
        data = file.read_bytes()
        if len(data) != size:
            raise ValueError("Output changed")
        call("workflow.output", name=file.name, base64=base64.b64encode(data).decode("ascii"))

    printed = stdout.getvalue()
    try:
        data = json.loads(printed)
        if not isinstance(data, dict):
            data = None
    except ValueError:
        data = None
    return {"output": printed, "data": data}
