"""Run selected and repository unittest files against a staged code change."""

import io
import json
import os
import sys
import unittest
from pathlib import Path


sys.dont_write_bytecode = True
repository = Path("input").resolve()
os.chdir(repository)
sys.path[:0] = [str(repository), str(repository / "src"), str(repository / "tests")]
settings = json.loads(Path(os.environ["AEP_WORKFLOW_PARAMS"]).read_text(encoding="utf-8"))


def check(pattern):
    loader = unittest.TestLoader()
    suite = loader.discover(str(repository / "tests"), pattern=pattern)
    stream = io.StringIO()
    result = unittest.TextTestRunner(stream=stream).run(suite)
    return {"passed": result.testsRun > 0 and result.wasSuccessful(),
            "count": result.testsRun, "report": stream.getvalue()[-2400:]}


checks = [check(Path(test).name) for test in settings["tests"]]
checks.append(check("test_*.py"))
print(json.dumps({"passed": all(item["passed"] for item in checks), "checks": checks}))
