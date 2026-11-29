"""OEP log and test-result toolkit for the builder sandbox.

Streams large text logs instead of loading them, turns lines into rows, normalizes CSV and JSON,
aggregates results and writes CSV, JSON or XLSX files under output/.

Typical use inside oep_python:

    import oep_logkit as lk
    info = lk.profile("input/run.log")                 # sample the format first
    rows = lk.extract("input/run.log", "{time} [{level}] {case}: {result}")
    summary = lk.pass_fail(rows, "result", by=["case"])
    lk.write_xlsx({"rows": rows, "summary": summary}, "report.xlsx")
"""

from .text import count, detect_encoding, extract, grep, iter_extract, lines, profile, template_pattern
from .tables import (aggregate, columns, flatten, merge, normalize, pass_fail, read_csv, read_json, read_jsonl,
                     to_dataframe, to_number, where)
from .outputs import input_path, output_path, write_csv, write_json, write_text, write_xlsx

__all__ = [
    "aggregate", "columns", "count", "detect_encoding", "extract", "flatten", "grep", "input_path", "iter_extract", "lines", "merge",
    "normalize", "output_path", "pass_fail", "profile", "read_csv", "read_json", "read_jsonl", "template_pattern",
    "to_dataframe", "to_number", "where", "write_csv", "write_json", "write_text", "write_xlsx",
]
__version__ = "1.0.0"
