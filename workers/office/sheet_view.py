"""Read workbooks (.xlsx, .xlsm) and CSV files into the sheet view: tabs, displayed cell values, merges and frozen panes.

Writes workbook.json and one sheet-N.json per visible sheet into an output folder. Formulas show their cached values
(nothing is recalculated and macros are never read). Worksheets and shared strings are parsed as streams, so a large
file is read without loading its XML at once; each sheet keeps its first ROW_LIMIT rows and reports the total.
"""

import csv
import datetime
import io
import json
import math
import os
import posixpath
import re
import sys
from xml.etree import ElementTree as ET

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from xlsx_to_text import MIB, REL, DOC, ConversionLimit, OfficeArchive  # noqa: E402

NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
FILE_LIMIT = 64 * MIB
ROW_LIMIT = int(os.environ.get("OEP_SHEET_ROW_LIMIT", "10000"))
COLUMN_LIMIT = 1000
CELL_LIMIT = 1_500_000
SHEET_LIMIT = 200
SCAN_LIMIT = 512 * MIB
STRING_LIMIT = 128 * MIB
TEXT_LIMIT = 32 * 1024
MAIN_TYPES = {
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
    "application/vnd.ms-excel.sheet.macroEnabled.main+xml",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml",
    "application/vnd.ms-excel.template.macroEnabled.main+xml",
}
BUILTIN = {
    0: "General", 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 5: '"$"#,##0_);("$"#,##0)',
    6: '"$"#,##0_);[Red]("$"#,##0)', 7: '"$"#,##0.00_);("$"#,##0.00)', 8: '"$"#,##0.00_);[Red]("$"#,##0.00)',
    9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "General", 13: "General", 14: "yyyy/m/d", 15: "d-mmm-yy",
    16: "d-mmm", 17: "mmm-yy", 18: "h:mm AM/PM", 19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss",
    22: "yyyy/m/d h:mm", 37: "#,##0_);(#,##0)", 38: "#,##0_);[Red](#,##0)", 39: "#,##0.00_);(#,##0.00)",
    40: "#,##0.00_);[Red](#,##0.00)", 45: "mm:ss", 46: "[h]:mm:ss", 47: "mm:ss.0", 48: "##0.0E+0", 49: "@",
}
# East Asian built-in date formats (ids 27-36 and 50-58) are shown as the ISO-like short date.
for _id in [*range(27, 37), *range(50, 59)]:
    BUILTIN[_id] = "yyyy/m/d"
MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
          "November", "December"]
DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
ERRORS = {"#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A", "#GETTING_DATA", "#SPILL!", "#CALC!"}


def column_number(letters):
    value = 0
    for letter in letters:
        value = value * 26 + ord(letter) - 64
    return value


def reference(value):
    match = re.fullmatch(r"\$?([A-Z]{1,3})\$?([1-9][0-9]{0,6})", value or "")
    if not match:
        return None
    return int(match[2]), column_number(match[1])


def stream(archive, name, budget):
    """XML events of one part without a DTD, read in chunks so huge worksheets stay out of memory."""
    entry = archive.getinfo(name)
    with archive.open(entry) as raw:
        head = raw.read(65536)
        if re.search(rb"<!DOCTYPE", head, re.I):
            raise ValueError("DTD is unsupported")
        parser = ET.XMLPullParser(events=("start", "end"))
        parser.feed(head)
        used = len(head)
        yield from parser.read_events()
        while True:
            chunk = raw.read(MIB)
            if not chunk:
                break
            used += len(chunk)
            if used > budget:
                raise ConversionLimit("XML scan limit")
            parser.feed(chunk)
            yield from parser.read_events()
        parser.close()
        yield from parser.read_events()


def split_sections(code):
    sections, current, quoted, bracket, escape = [], "", False, False, False
    for char in code:
        if escape:
            current += char
            escape = False
        elif char == "\\" and not quoted:
            current += char
            escape = True
        elif char == '"':
            quoted = not quoted
            current += char
        elif char == "[" and not quoted:
            bracket = True
            current += char
        elif char == "]" and not quoted:
            bracket = False
            current += char
        elif char == ";" and not quoted and not bracket:
            sections.append(current)
            current = ""
        else:
            current += char
    sections.append(current)
    return sections


TOKEN = re.compile(r'"[^"]*"|\\.|_.|\*.|\[[^\]]*\]|yyyy|yy|e|mmmmm|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|AM/PM|am/pm|A/P|a/p'
                   r'|\.0+|0|#|\?|,|\.|%|E[+-]|e[+-]|@|.', re.S)


def tokens(section):
    result = []
    for match in TOKEN.finditer(section):
        token = match[0]
        if token.startswith("[") and token.endswith("]"):
            inner = token[1:-1]
            if re.fullmatch(r"[hH]+|[mM]+|[sS]+", inner):
                result.append(("elapsed", inner.lower()))
            elif inner.startswith("$"):
                symbol = inner[1:].split("-", 1)[0]
                if symbol:
                    result.append(("text", symbol))
            continue  # colours, conditions and locale tags
        if token.startswith('"'):
            result.append(("text", token[1:-1]))
        elif token.startswith("\\"):
            result.append(("text", token[1:]))
        elif token.startswith("_"):
            result.append(("text", " "))
        elif token.startswith("*"):
            continue
        else:
            result.append(("code", token))
    return result


def is_date(parts):
    return any(kind == "elapsed" or kind == "code" and re.fullmatch(r"y+|e|m+|d+|h+|s+|AM/PM|am/pm|A/P|a/p", value)
               for kind, value in parts)


def serial_date(value, date1904):
    if date1904:
        base = datetime.datetime(1904, 1, 1)
    elif value < 60:
        base = datetime.datetime(1899, 12, 31)
    else:
        base = datetime.datetime(1899, 12, 30)
    return base + datetime.timedelta(days=value)


def format_date(value, parts, date1904):
    if not -1 < value < 2958466:
        return None
    moment = serial_date(value, date1904)
    moment = moment + datetime.timedelta(microseconds=500_000) if not any(
        kind == "code" and value_.startswith(".0") for kind, value_ in parts) else moment
    twelve = any(kind == "code" and value_.lower() in {"am/pm", "a/p"} for kind, value_ in parts)
    out = []
    codes = [(index, value_) for index, (kind, value_) in enumerate(parts) if kind == "code"]
    for index, (kind, token) in enumerate(parts):
        if kind == "text":
            out.append(token)
            continue
        if kind == "elapsed":
            total = value * 24 if token.startswith("h") else value * 1440 if token.startswith("m") else value * 86400
            out.append(str(int(total)).zfill(len(token)))
            continue
        lower = token.lower()
        position = next(i for i, (where, _) in enumerate(codes) if where == index)
        before = next((value_.lower() for _, value_ in reversed(codes[:position]) if re.fullmatch(r"[hsdy]+|m+", value_.lower())), "")
        after = next((value_.lower() for _, value_ in codes[position + 1:] if re.fullmatch(r"[hsdy]+|m+", value_.lower())), "")
        if lower in {"yyyy", "e"}:
            out.append(str(moment.year))
        elif lower == "yy":
            out.append(f"{moment.year % 100:02d}")
        elif lower.startswith("m") and len(lower) <= 2 and (before.startswith("h") or after.startswith("s")):
            out.append(f"{moment.minute:02d}" if lower == "mm" else str(moment.minute))
        elif lower == "mmmmm":
            out.append(MONTHS[moment.month - 1][0])
        elif lower == "mmmm":
            out.append(MONTHS[moment.month - 1])
        elif lower == "mmm":
            out.append(MONTHS[moment.month - 1][:3])
        elif lower == "mm":
            out.append(f"{moment.month:02d}")
        elif lower == "m":
            out.append(str(moment.month))
        elif lower == "dddd":
            out.append(DAYS[moment.weekday()])
        elif lower == "ddd":
            out.append(DAYS[moment.weekday()][:3])
        elif lower == "dd":
            out.append(f"{moment.day:02d}")
        elif lower == "d":
            out.append(str(moment.day))
        elif lower in {"hh", "h"}:
            hour = moment.hour % 12 or 12 if twelve else moment.hour
            out.append(f"{hour:02d}" if lower == "hh" else str(hour))
        elif lower in {"ss", "s"}:
            out.append(f"{moment.second:02d}" if lower == "ss" else str(moment.second))
        elif lower.startswith(".0"):
            digits = len(lower) - 1
            out.append("." + f"{moment.microsecond / 1e6:.{digits}f}"[2:])
        elif lower == "am/pm":
            out.append("AM" if moment.hour < 12 else "PM")
        elif lower == "a/p":
            out.append("A" if moment.hour < 12 else "P")
        else:
            out.append(token)
    return "".join(out)


def general(value):
    if value == int(value) and abs(value) < 1e15:
        return str(int(value))
    text = f"{value:.10g}"
    if "e" in text:
        mantissa, exponent = text.split("e")
        return f"{mantissa}E{'+' if int(exponent) >= 0 else '-'}{abs(int(exponent)):02d}"
    return text


def format_number(value, parts):
    codes = [token for kind, token in parts if kind == "code"]
    percent = codes.count("%")
    value *= 100 ** percent
    pattern = "".join(token for token in codes if token in {"0", "#", "?", ",", "."} or token.startswith(".0")
                      or token.lower() in {"e+", "e-"})
    if not re.search(r"[0#?]", pattern):
        number = None
    else:
        scientific = re.search(r"[eE][+-]", pattern)
        integer, _, fraction = pattern.partition(".")
        if scientific:
            mantissa = re.split(r"[eE][+-]", pattern)[0]
            decimals = len(re.sub(r"[^0#?]", "", mantissa.partition(".")[2]))
            exponent_digits = max(1, len(re.sub(r"[^0]", "", re.split(r"[eE][+-]", pattern)[1])))
            text = f"{abs(value):.{decimals}E}"
            base, exponent = text.split("E")
            number = f"{base}E{'-' if int(exponent) < 0 else '+'}{str(abs(int(exponent))).zfill(exponent_digits)}"
        else:
            fraction_digits = re.sub(r"[^0#?]", "", fraction)
            decimals = len(fraction_digits)
            minimum = len(fraction_digits.rstrip("#?"))
            minimum_integer = len(re.sub(r"[^0]", "", integer))
            grouped = "," in integer.strip(",") or re.search(r"[0#?],[0#?]", integer)
            scale = len(integer) - len(integer.rstrip(","))
            value /= 1000 ** scale
            rounded = round(abs(value), decimals)
            whole, _, part = f"{rounded:.{decimals}f}".partition(".")
            part = part.rstrip("0").ljust(minimum, "0") if decimals else ""
            whole = whole.lstrip("0").rjust(minimum_integer, "0")
            if grouped:
                whole = f"{int(whole or 0):,}" if whole else whole
            number = whole + ("." + part if part or "." in pattern and minimum else "")
    out, placed = [], False
    for kind, token in parts:
        if kind == "text":
            out.append(token)
        elif token in {"0", "#", "?", ",", "."} or token.startswith(".0") or token.lower() in {"e+", "e-"}:
            if not placed and number is not None:
                out.append(number)
                placed = True
        elif token == "%":
            out.append("%")
        elif token == "@":
            continue
        else:
            out.append(token)
    if number is not None and not placed:
        out.append(number)
    return "".join(out)


def display_number(value, code, date1904):
    if not math.isfinite(value):
        return "#NUM!"
    if not code or code.lower() == "general" or code == "@":
        return general(value)
    sections = split_sections(code)
    section = sections[0]
    negative_section = False
    if value < 0 and len(sections) > 1 and sections[1].strip():
        section, negative_section = sections[1], True
    elif value == 0 and len(sections) > 2 and sections[2].strip():
        section = sections[2]
    parts = tokens(section)
    if not parts or all(kind == "text" for kind, _ in parts) and section.strip().lower() == "general":
        return general(value)
    try:
        if is_date(parts):
            return format_date(value, parts, date1904) or general(value)
        text = format_number(abs(value) if negative_section or value >= 0 else abs(value), parts)
        if value < 0 and not negative_section and re.search(r"\d", text) and round(abs(value), 10):
            text = "-" + text
        return text
    except (ValueError, OverflowError, IndexError):
        return general(value)


def text_of(item):
    """Plain or rich text; phonetic guides (rPh) are not part of the displayed value."""
    parts = []
    for child in item:
        if child.tag == NS + "t":
            parts.append(child.text or "")
        elif child.tag == NS + "r":
            parts.extend(node.text or "" for node in child.findall(NS + "t"))
    return "".join(parts)


def rgb(node):
    value = node.get("rgb") if node is not None else None
    if value and re.fullmatch(r"[0-9A-Fa-f]{8}", value):
        return value[2:].upper() if value[:2].upper() != "00" or value[2:] != "000000" else None
    return None


def styles(archive, names):
    if "xl/styles.xml" not in names:
        return [], [{}]
    root = archive.xml("xl/styles.xml")
    formats = dict(BUILTIN)
    for node in root.findall(f"{NS}numFmts/{NS}numFmt"):
        try:
            formats[int(node.get("numFmtId"))] = node.get("formatCode", "General")[:200]
        except (TypeError, ValueError):
            continue
    fonts = []
    for font in root.findall(f"{NS}fonts/{NS}font"):
        entry = {}
        bold, italic, underline = font.find(NS + "b"), font.find(NS + "i"), font.find(NS + "u")
        if bold is not None and bold.get("val", "1") not in {"0", "false"}:
            entry["b"] = 1
        if italic is not None and italic.get("val", "1") not in {"0", "false"}:
            entry["i"] = 1
        if underline is not None and underline.get("val", "single") != "none":
            entry["u"] = 1
        colour = rgb(font.find(NS + "color"))
        if colour and colour != "000000":
            entry["color"] = colour
        fonts.append(entry)
    fills = []
    for fill in root.findall(f"{NS}fills/{NS}fill"):
        pattern = fill.find(NS + "patternFill")
        colour = rgb(pattern.find(NS + "fgColor")) if pattern is not None and pattern.get("patternType") == "solid" else None
        fills.append(colour)
    codes, views = [], []
    for xf in root.findall(f"{NS}cellXfs/{NS}xf")[:65536]:
        try:
            number_id = int(xf.get("numFmtId", "0"))
        except ValueError:
            number_id = 0
        codes.append(formats.get(number_id, "General"))
        view = {}
        font_id, fill_id = int(xf.get("fontId", "0") or 0), int(xf.get("fillId", "0") or 0)
        if 0 <= font_id < len(fonts):
            view.update(fonts[font_id])
        if 0 <= fill_id < len(fills) and fills[fill_id]:
            view["fill"] = fills[fill_id]
        alignment = xf.find(NS + "alignment")
        if alignment is not None:
            if alignment.get("horizontal") in {"left", "center", "right", "justify", "centerContinuous"}:
                view["align"] = "center" if alignment.get("horizontal") == "centerContinuous" else alignment.get("horizontal")
            if alignment.get("wrapText") in {"1", "true"}:
                view["wrap"] = 1
        views.append(view)
    return codes, views or [{}]


def shared_strings(archive, names):
    if "xl/sharedStrings.xml" not in names:
        return []
    values, left, table = [], STRING_LIMIT, None
    for event, node in stream(archive, "xl/sharedStrings.xml", STRING_LIMIT * 2):
        if event == "start":
            if node.tag == NS + "sst":
                table = node
            continue
        if node.tag == NS + "si":
            text = text_of(node)[:TEXT_LIMIT]
            left -= len(text)
            if left < 0 or len(values) >= 4_000_000:
                raise ConversionLimit("shared string limit")
            values.append(text)
            node.clear()
            if table is not None and len(table) and table[0] is node:
                table.remove(node)
    return values


def check_package(archive):
    entries = archive.infolist()
    if len(entries) > 20_000:
        raise ConversionLimit("ZIP entry count limit")
    names = {entry.filename for entry in entries}
    if len(names) != len(entries):
        raise ValueError("duplicate ZIP entry")
    for entry in entries:
        name = entry.filename
        if entry.flag_bits & 1 or re.search(r"[\\:%?#\x00-\x1f]", name) or set(name.rstrip("/").split("/")) & {"", ".", ".."}:
            raise ValueError("unsupported ZIP entry")
    manifest = archive.xml("[Content_Types].xml")
    root_links = {link.get("Type"): link.get("Target", "") for link in archive.xml("_rels/.rels").findall(REL + "Relationship")}
    main = root_links.get(DOC + "/officeDocument", "").lstrip("/")
    if not re.fullmatch(r"[A-Za-z0-9_-]+(?:/[A-Za-z0-9_.-]+)*\.xml", main) or main not in names:
        raise ValueError("invalid workbook part")
    if not any(item.get("PartName") == "/" + main and item.get("ContentType") in MAIN_TYPES for item in manifest):
        raise ValueError("unsupported Office package type")
    return names, main


def part_target(base, value):
    name = posixpath.normpath(value[1:] if value.startswith("/") else posixpath.join(posixpath.dirname(base), value))
    if not re.fullmatch(r"[A-Za-z0-9_-]+(?:/[A-Za-z0-9_.-]+)*\.xml", name) or ".." in name.split("/"):
        raise ValueError("invalid worksheet target")
    return name


class Budget:
    def __init__(self):
        self.cells = CELL_LIMIT


def read_sheet(archive, part, strings, codes, date1904, budget):
    rows, merges, widths = [], [], {}
    frozen = {}
    total_rows, max_column, dimension_rows = 0, 0, None
    truncated = False
    sheet_data = None
    row_index = 0
    scanning_only = False
    for event, node in stream(archive, part, SCAN_LIMIT):
        tag = node.tag
        if event == "start":
            if tag == NS + "sheetData":
                sheet_data = node
            continue
        if tag == NS + "dimension":
            last = (node.get("ref") or "").split(":")[-1]
            found = reference(last)
            if found:
                dimension_rows = found[0]
        elif tag == NS + "pane" and node.get("state") in {"frozen", "frozenSplit"}:
            try:
                frozen = {key: int(float(node.get(name))) for key, name in (("rows", "ySplit"), ("cols", "xSplit"))
                          if node.get(name) and 0 < int(float(node.get(name))) <= 50}
            except ValueError:
                frozen = {}
        elif tag == NS + "col":
            try:
                first, last, width = int(node.get("min")), int(node.get("max")), float(node.get("width", "0"))
            except (TypeError, ValueError):
                continue
            if node.get("hidden") in {"1", "true"}:
                width = 0
            for column in range(max(1, first), min(last, COLUMN_LIMIT) + 1):
                widths[column] = round(min(width, 255) * 7 + 5) if width else 0
        elif tag == NS + "row":
            try:
                row_index = int(node.get("r")) if node.get("r") else row_index + 1
            except ValueError:
                row_index += 1
            total_rows = max(total_rows, row_index)
            if not scanning_only:
                if len(rows) >= ROW_LIMIT or budget.cells <= 0:
                    truncated, scanning_only = True, True
                else:
                    cells, column = [], 0
                    for cell in node.findall(NS + "c"):
                        found = reference(cell.get("r"))
                        column = found[1] if found else column + 1
                        if column > COLUMN_LIMIT:
                            truncated = True
                            continue
                        value = cell_text(cell, strings, codes, date1904)
                        if value is None and not cell.get("s"):
                            continue
                        text, number = value if value is not None else ("", False)
                        style = int(cell.get("s", "0") or 0)
                        entry = [column, text]
                        if style or number:
                            entry.append(style)
                        if number:
                            entry.append(1)
                        cells.append(entry)
                        max_column = max(max_column, column)
                    budget.cells -= len(cells)
                    entry = {"r": row_index, "c": cells}
                    height = node.get("ht")
                    if node.get("customHeight") in {"1", "true"} and height:
                        try:
                            entry["h"] = round(min(float(height), 409) * 4 / 3)
                        except ValueError:
                            pass
                    if node.get("hidden") in {"1", "true"}:
                        entry["hidden"] = 1
                    rows.append(entry)
            node.clear()
            if sheet_data is not None and len(sheet_data) and sheet_data[0] is node:
                sheet_data.remove(node)
        elif tag == NS + "mergeCell":
            parts = (node.get("ref") or "").split(":")
            if len(parts) == 2 and len(merges) < 10_000:
                start, end = reference(parts[0]), reference(parts[1])
                if start and end and start[0] <= end[0] and start[1] <= end[1]:
                    merges.append([start[0], start[1], end[0], end[1]])
    stored = rows[-1]["r"] if rows else 0
    columns = min(max([max_column, *(merge[3] for merge in merges if merge[0] <= max(stored, 1))]), COLUMN_LIMIT)
    return {"rows": rows, "merges": merges, "widths": {str(key): value for key, value in widths.items() if key <= columns},
            "frozen": frozen, "columns": columns,
            "totalRows": max(total_rows, dimension_rows or 0), "storedRows": stored,
            "truncated": truncated}


def cell_text(cell, strings, codes, date1904):
    kind = cell.get("t", "n")
    value = cell.findtext(NS + "v")
    if kind == "inlineStr":
        inline = cell.find(NS + "is")
        return (text_of(inline)[:TEXT_LIMIT] if inline is not None else "", False)
    if value is None:
        return None
    if kind == "s":
        try:
            return (strings[int(value)], False)
        except (ValueError, IndexError):
            return ("", False)
    if kind == "b":
        return ("TRUE" if value.strip() == "1" else "FALSE", False)
    if kind == "e":
        return (value if value in ERRORS else "#VALUE!", False)
    if kind in {"str", "d"}:
        return (value[:TEXT_LIMIT], False)
    try:
        number = float(value)
    except ValueError:
        return (value[:TEXT_LIMIT], False)
    style = int(cell.get("s", "0") or 0)
    code = codes[style] if 0 <= style < len(codes) else "General"
    return (display_number(number, code, date1904), True)


def workbook(path, output):
    with open(path, "rb") as source:
        if os.fstat(source.fileno()).st_size > FILE_LIMIT:
            raise ConversionLimit("workbook size limit")
        with OfficeArchive(source) as archive:
            names, main = check_package(archive)
            book = archive.xml(main)
            if book.tag != NS + "workbook":
                raise ValueError("invalid workbook")
            properties = book.find(NS + "workbookPr")
            date1904 = properties is not None and properties.get("date1904") in {"1", "true"}
            rels = posixpath.join(posixpath.dirname(main), "_rels", posixpath.basename(main) + ".rels")
            links = {link.get("Id"): link for link in archive.xml(rels).findall(REL + "Relationship")
                     if link.get("TargetMode", "Internal") == "Internal"} if rels in names else {}
            codes, views = styles(archive, names)
            strings = shared_strings(archive, names)
            sheets = [sheet for sheet in book.findall(f"{NS}sheets/{NS}sheet") if sheet.get("state") not in {"hidden", "veryHidden"}]
            if not sheets:
                raise ValueError("no visible worksheet")
            if len(sheets) > SHEET_LIMIT:
                raise ConversionLimit("worksheet count limit")
            budget = Budget()
            summary = []
            for index, sheet in enumerate(sheets):
                link = links.get(sheet.get(R + "id"))
                name = (sheet.get("name") or f"Sheet{index + 1}")[:100]
                if link is None or link.get("Type") != DOC + "/worksheet":
                    # Chart sheets and dialog sheets have no cells.
                    summary.append({"name": name, "kind": "other"})
                    continue
                part = part_target(main, link.get("Target", ""))
                data = read_sheet(archive, part, strings, codes, date1904, budget) if part in names else {
                    "rows": [], "merges": [], "widths": {}, "frozen": {}, "columns": 0, "totalRows": 0, "storedRows": 0,
                    "truncated": False}
                file = f"sheet-{index}.json"
                with open(os.path.join(output, file), "x", encoding="utf-8") as handle:
                    json.dump({"name": name, **data}, handle, ensure_ascii=False, separators=(",", ":"))
                summary.append({"name": name, "file": file, "rows": data["totalRows"], "columns": data["columns"],
                                "storedRows": data["storedRows"], "truncated": data["truncated"]})
            write_book(output, summary, views)
            return len(summary)


def write_book(output, sheets, views):
    with open(os.path.join(output, "workbook.json"), "x", encoding="utf-8") as handle:
        json.dump({"sheets": sheets, "styles": views, "rowLimit": ROW_LIMIT}, handle, ensure_ascii=False, separators=(",", ":"))


NUMERIC = re.compile(r"[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?")


def decode_text(data):
    for encoding in ("utf-8-sig", "cp950"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return data.decode("cp1252", errors="replace")


def csv_sheet(path, output, name):
    with open(path, "rb") as source:
        data = source.read(FILE_LIMIT + 1)
    if len(data) > FILE_LIMIT:
        raise ConversionLimit("CSV size limit")
    text = decode_text(data)
    if "\x00" in text:
        raise ValueError("binary file")
    sample = text[:65536]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    rows, total, max_column, truncated, cells_left = [], 0, 0, False, CELL_LIMIT
    for values in csv.reader(io.StringIO(text, newline=""), dialect):
        total += 1
        if len(rows) >= ROW_LIMIT or cells_left <= 0:
            truncated = True
            continue
        cells = []
        for column, value in enumerate(values[:COLUMN_LIMIT], 1):
            if value == "":
                continue
            entry = [column, value[:TEXT_LIMIT]]
            if NUMERIC.fullmatch(value.strip()):
                entry += [0, 1]
            cells.append(entry)
        if len(values) > COLUMN_LIMIT:
            truncated = True
        max_column = max(max_column, min(len(values), COLUMN_LIMIT))
        cells_left -= len(cells)
        rows.append({"r": total, "c": cells})
    stored = rows[-1]["r"] if rows else 0
    sheet = {"name": name, "rows": rows, "merges": [], "widths": {}, "frozen": {}, "columns": max_column,
             "totalRows": total, "storedRows": stored, "truncated": truncated}
    with open(os.path.join(output, "sheet-0.json"), "x", encoding="utf-8") as handle:
        json.dump(sheet, handle, ensure_ascii=False, separators=(",", ":"))
    write_book(output, [{"name": name, "file": "sheet-0.json", "rows": total, "columns": max_column, "storedRows": stored,
                         "truncated": truncated}], [{}])
    return 1


if __name__ == "__main__":
    try:
        arguments = sys.argv[1:]
        if len(arguments) not in {2, 4} or not os.path.isdir(arguments[1]):
            raise ValueError("usage: sheet_view.py <file> <output folder> [--csv <sheet name>]")
        if len(arguments) == 4 and arguments[2] == "--csv":
            count = csv_sheet(arguments[0], arguments[1], arguments[3][:100] or "CSV")
        else:
            count = workbook(arguments[0], arguments[1])
        sys.stdout.write(json.dumps({"sheets": count}))
    except ConversionLimit:
        sys.stderr.write("Sheet view limit exceeded.\n")
        sys.exit(2)
    except Exception:
        sys.stderr.write("Invalid or unsupported workbook.\n")
        sys.exit(1)
