"""Write results under output/ (collected by OEP after the sandbox run) and resolve input/ names."""

import json
import re
from pathlib import Path
from .tables import columns, rows_to_csv_text

_SEGMENT = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._()+-]{0,119}$")
_SHEET = re.compile(r"[\[\]:*?/\\]")


def _relative(name):
    parts = str(name).replace("\\", "/").split("/")
    if not parts or len(parts) > 4 or any(not _SEGMENT.match(part) or part.endswith((".", " ")) for part in parts):
        raise ValueError("Use a short relative name such as report.xlsx or tables/summary.csv")
    return parts


def output_path(name):
    """Path under output/ for a new result file. Folders are created as needed."""
    path = Path.cwd().joinpath("output", *_relative(name))
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def input_path(name):
    """Path of a staged input file under input/."""
    path = Path.cwd().joinpath("input", *_relative(name))
    if not path.is_file():
        raise FileNotFoundError("No staged input named %s" % name)
    return path


def write_text(text, name):
    path = output_path(name)
    path.write_text(text, encoding="utf-8", newline="\n")
    return path.relative_to(Path.cwd()).as_posix()


def write_csv(rows, name, header=None):
    """Write rows as UTF-8 CSV with a BOM so Excel opens Chinese text correctly."""
    path = output_path(name)
    path.write_text(rows_to_csv_text(rows, header), encoding="utf-8-sig", newline="")
    return path.relative_to(Path.cwd()).as_posix()


def write_json(data, name, indent=2):
    path = output_path(name)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=indent, default=str), encoding="utf-8", newline="\n")
    return path.relative_to(Path.cwd()).as_posix()


def _cell(value):
    if value is None or isinstance(value, (int, float, bool)):
        return value
    text = str(value)
    # Excel limits a cell to 32,767 characters; formulas are written as text.
    text = text[:32767]
    return "'" + text if text.startswith("=") else text


def write_xlsx(data, name, freeze_header=True):
    """Write one sheet (a list of rows) or several sheets ({"sheet name": rows}) with streaming openpyxl."""
    try:
        from openpyxl import Workbook
    except ImportError as error:
        raise RuntimeError("openpyxl is not available in this environment; use write_csv instead") from error
    sheets = data if isinstance(data, dict) else {"Sheet1": data}
    if not sheets or len(sheets) > 50:
        raise ValueError("Provide 1 to 50 sheets")
    book = Workbook(write_only=True)
    used = set()
    for title, rows in sheets.items():
        clean = _SHEET.sub("_", str(title))[:31] or "Sheet"
        if clean.lower() in used:
            raise ValueError("Sheet names must be unique: %s" % clean)
        used.add(clean.lower())
        sheet = book.create_sheet(clean)
        rows = rows if isinstance(rows, list) else [rows]
        if rows and isinstance(rows[0], dict):
            header = columns(rows)
            if freeze_header:
                sheet.freeze_panes = "A2"
            sheet.append(header)
            for row in rows:
                sheet.append([_cell(row.get(key)) for key in header])
        else:
            for row in rows:
                sheet.append([_cell(value) for value in (row if isinstance(row, (list, tuple)) else [row])])
    path = output_path(name)
    book.save(path)
    return path.relative_to(Path.cwd()).as_posix()
