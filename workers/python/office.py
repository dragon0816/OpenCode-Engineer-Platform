"""Process staged copies of Office files in OEP's AppContainer."""

from datetime import date, datetime, time, timedelta
from pathlib import Path
import os
import re
import struct
import tempfile
from zipfile import ZipFile


def checked_package(path):
    with ZipFile(path) as archive:
        entries = archive.infolist()
        if len(entries) > 4096 or sum(entry.file_size for entry in entries) > 128 * 1024 * 1024:
            raise ValueError("Office package exceeds expansion bounds")
        if len({entry.filename.casefold() for entry in entries}) != len(entries):
            raise ValueError("Office package contains duplicate parts")
        if any("vbaproject" in entry.filename.lower() for entry in entries):
            raise ValueError("Macro-enabled packages are unsupported")


def check_legacy_book(path):
    from card_signatures import CompoundFile

    container = CompoundFile(path.read_bytes())
    if container.storages or set(container.streams) & {"encryptioninfo", "encryptedpackage"}:
        raise ValueError("Legacy workbook contains active or encrypted data")
    data = container.named_stream("Workbook")
    if not data or data[:2] != b"\x09\x08":
        raise ValueError("Expected a BIFF8 workbook")
    offset = 0
    while offset < len(data):
        if not any(data[offset:offset + 4]) and not any(data[offset:]):
            break
        record, size = struct.unpack_from("<HH", data, offset)
        offset += 4
        end = offset + size
        if end > len(data):
            raise ValueError("Truncated legacy workbook record")
        # A COM session can evaluate legacy formula, macro, DDE and connection records on open.
        if record in {0x0006, 0x0018, 0x002F, 0x0059, 0x01AE, 0x01B8, 0x0236, 0x0802, 0x0876}:
            raise ValueError("Unsupported legacy workbook record")
        if record == 0x0809 and (size < 4 or struct.unpack_from("<HH", data, offset)[1] not in {5, 16, 32}):
            raise ValueError("Unsupported legacy workbook stream")
        if record == 0x0085 and (size < 6 or data[offset + 5] not in {0, 2}):
            raise ValueError("Unsupported legacy sheet")
        offset = end


_local_functions = {
    "ABS", "AND", "AVERAGE", "COUNT", "COUNTA", "COUNTIF", "IF", "IFERROR", "MAX", "MIN", "NOT", "OR",
    "PRODUCT", "ROUND", "ROUNDDOWN", "ROUNDUP", "SQRT", "SUBTOTAL", "SUM", "SUMIF", "SUMPRODUCT",
}


def check_excel_recalculation(path):
    from defusedxml.ElementTree import fromstring

    checked_package(path)
    with ZipFile(path) as archive:
        for name in archive.namelist():
            lower = name.lower()
            if lower.startswith(("xl/externallinks/", "xl/macrosheets/", "xl/querytables/", "xl/embeddings/", "xl/activex/")) or lower == "xl/connections.xml":
                raise ValueError("Workbook contains an external or active feature")
            if lower.endswith(".rels"):
                if any(node.get("TargetMode", "").lower() == "external" for node in fromstring(archive.read(name))):
                    raise ValueError("Workbook contains an external relationship")
            if lower.startswith("xl/") and lower.endswith(".xml"):
                for node in fromstring(archive.read(name)).iter():
                    if node.tag.rsplit("}", 1)[-1] not in {"f", "formula", "formula1", "formula2", "definedName", "calculatedColumnFormula"}:
                        continue
                    formula = re.sub(r'"(?:[^"]|"")*"', "", node.text or "")
                    if re.search(r"[\[\]|]", formula) or any(function.upper() not in _local_functions
                            for function in re.findall(r"([\w.]+)\s*\(", formula)):
                        raise ValueError("Recalculation accepts local spreadsheet formulas")


def scalar(value):
    if isinstance(value, (date, datetime, time)):
        return value.isoformat()
    if isinstance(value, timedelta):
        return value.total_seconds()
    if isinstance(value, str):
        return value[:4096]
    return value


def excel(path, output, request, writing):
    from openpyxl import load_workbook
    from openpyxl.utils.cell import range_boundaries

    left, top, right, bottom = range_boundaries(request["range"])
    book = load_workbook(path, data_only=not writing, read_only=not writing)
    try:
        sheet = book[request["sheet"]]
        if not writing:
            return {"values": [[scalar(value) for value in row] for row in sheet.iter_rows(
                min_row=top, max_row=bottom, min_col=left, max_col=right, values_only=True)]}
        for row, values in enumerate(request["values"], top):
            for column, value in enumerate(values, left):
                cell = sheet.cell(row, column)
                cell.value = value
                if isinstance(value, str):
                    cell.data_type = "s"
        book.save(output / "result.xlsx")
        return {"written": True}
    finally:
        book.close()


def paragraphs(container):
    yield from container.paragraphs
    for table in container.tables:
        seen = set()
        for row in table.rows:
            for cell in row.cells:
                if cell._tc not in seen:
                    seen.add(cell._tc)
                    yield from paragraphs(cell)


def replace_fields(paragraph, fields, used):
    runs = paragraph.runs
    source = "".join(run.text for run in runs)
    offsets = []
    cursor = 0
    for run in runs:
        offsets.append(cursor)
        cursor += len(run.text)
    for match in reversed(list(re.finditer(r"\{\{([a-zA-Z][a-zA-Z0-9_-]{0,63})\}\}", source))):
        name = match[1]
        if name not in fields:
            continue
        used.add(name)
        start, end = match.span()
        for index, run in enumerate(runs):
            offset = offsets[index]
            original_end = offsets[index + 1] if index + 1 < len(runs) else len(source)
            if start >= original_end or end <= offset:
                continue
            prefix = run.text[:max(0, start - offset)]
            suffix = run.text[end - offset:] if end < original_end else ""
            run.text = prefix + (fields[name] if offset <= start < original_end else "") + suffix


def word(path, output, request):
    from docx import Document

    document = Document(path)
    fields = request.get("fields")
    if fields is None:
        text = "\n".join(paragraph.text for paragraph in document.paragraphs)
        tables = [[[cell.text for cell in row.cells] for row in table.rows] for table in document.tables]
        return {"text": text, "tables": tables}
    used = set()
    for paragraph in paragraphs(document):
        replace_fields(paragraph, fields, used)
    for section in document.sections:
        for part in (section.header, section.first_page_header, section.even_page_header,
                     section.footer, section.first_page_footer, section.even_page_footer):
            if not part.is_linked_to_previous:
                for paragraph in paragraphs(part):
                    replace_fields(paragraph, fields, used)
    if used != fields.keys():
        raise ValueError("Template field is absent")
    document.save(output / "result.docx")
    return {"filled": sorted(used)}


def run(plan):
    workspace = Path(__file__).resolve().parent.parent / "workspace"
    output = workspace / "output"
    tempfile.tempdir = str(output)
    os.environ["TEMP"] = os.environ["TMP"] = str(output)
    operation, request = plan["operation"], plan["request"]
    if operation == "excel-check-legacy":
        check_legacy_book(workspace / "input" / "input.xls")
        return {"checked": True}
    if operation == "excel-check-recalculation":
        check_excel_recalculation(workspace / "input" / "input.xlsx")
        return {"checked": True}
    path = workspace / "input" / ("input.docx" if operation == "word-fill" else "input.xlsx")
    checked_package(path)
    if operation == "word-fill":
        return word(path, output, request)
    if operation in ("excel-read", "excel-write"):
        return excel(path, output, request, operation == "excel-write")
    raise ValueError("Unsupported operation")
