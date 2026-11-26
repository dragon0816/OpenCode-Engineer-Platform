"""Convert static HTML media without executing page code or loading resources."""

import base64
import binascii
import json
import re
from html import escape
from math import isfinite

MAX_ROWS = 200
MAX_COLUMNS = 40
MAX_INLINE_BYTES = 1024 * 1024
_INLINE_IMAGE = re.compile(r"data:(image/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=\s]+)", re.I)
_ASSET_MARKER = re.compile(r"(!\[(?:\\.|[^\\\]])*\]\(bi-asset:image:\d{1,3}\))")


def inline_image(source):
    match = _INLINE_IMAGE.fullmatch(source)
    if not match or len(source) > MAX_INLINE_BYTES * 2:
        return None
    try:
        data = base64.b64decode(re.sub(r"\s+", "", match[2]), validate=True)
    except binascii.Error:
        return None
    if len(data) <= MAX_INLINE_BYTES:
        return {"mime": match[1].lower(), "base64": base64.b64encode(data).decode("ascii")}


def _cell(text):
    parts = _ASSET_MARKER.split(" ".join(text.split())[:2000])
    return "".join(part if index % 2 else part.replace("\\", "\\\\") for index, part in enumerate(parts)).replace("|", "\\|")


def markdown_table(columns, rows):
    def line(cells):
        return "| " + " | ".join(map(_cell, cells)) + " |"

    return "\n".join([line(columns), line(["---"] * len(columns)), *map(line, rows)])


class Table:
    def __init__(self):
        self.rows = []
        self.row = []
        self.cell = None
        self.depth = 1
        self.section = ""

    def start(self, tag, attrs):
        if tag == "table":
            self.depth += 1
        if self.depth != 1:
            return
        if tag in ("thead", "tbody", "tfoot"):
            self.section = tag
        if tag == "tr":
            self.end("tr")
        if tag in ("td", "th"):
            self.end("td")
            spans = [attrs.get(key, "1") for key in ("colspan", "rowspan")]
            width, height = [max(1, min(MAX_COLUMNS, int(value))) if re.fullmatch(r"[0-9]{1,5}", value) else 1 for value in spans]
            self.cell = ([], width, height, tag == "th")

    def text(self, text):
        if self.cell is not None:
            self.cell[0].append(text)

    def end(self, tag):
        if tag == "table":
            self.depth -= 1
        if self.depth not in (0, 1) or self.depth == 1 and tag == "table":
            return
        if tag in ("td", "th", "tr", "table") and self.cell is not None:
            parts, width, height, header = self.cell
            if len(self.row) < MAX_COLUMNS:
                self.row.append((" ".join(parts), width, height, header))
            self.cell = None
        if tag in ("tr", "table", "thead", "tbody", "tfoot") and self.row:
            if len(self.rows) < MAX_ROWS:
                self.rows.append((self.section, self.row))
            self.row = []
        if self.section == tag:
            self.section = ""

    def markdown(self):
        occupied = {}
        grid = []
        headers = []
        for index, (section, row) in enumerate(self.rows):
            is_header = section == "thead" or not grid and all(cell[-1] for cell in row)
            column = 0
            for value, width, height, _ in row:
                while column < MAX_COLUMNS and (index, column) in occupied:
                    column += 1
                for x in range(column, min(column + width, MAX_COLUMNS)):
                    for y in range(index, min(index + height, len(self.rows))):
                        occupied.setdefault((y, x), value if (y == index or is_header) and (x == column or is_header) else "")
                column += width
            (headers if is_header else grid).append(index)
        if not occupied:
            return ""
        width = max(column for _, column in occupied) + 1
        columns = [" / ".join(dict.fromkeys(occupied.get((index, column), "") for index in headers if occupied.get((index, column))))
                   for column in range(width)]
        return markdown_table(columns, [[occupied.get((index, column), "") for column in range(width)] for index in grid])


def _chart_cell(value):
    if isinstance(value, str) and 0 < len(value) <= 300:
        return value
    if isinstance(value, (int, float)) and not isinstance(value, bool) and abs(value) <= 1e100 and isfinite(value):
        return str(value)


def chart_table(raw):
    """Read declared chart cells, Chart.js data or labelled SVG points."""
    if not raw or len(raw) > 48_000:
        return ""
    try:
        data = json.loads(raw)
    except (ValueError, RecursionError):
        return ""
    if not isinstance(data, dict):
        return ""
    data = data.get("data", data)
    if not isinstance(data, dict):
        return ""
    columns, rows = data.get("columns"), data.get("rows")
    labels, series = data.get("labels"), data.get("datasets")
    if isinstance(labels, list) and 0 < len(labels) <= MAX_ROWS and isinstance(series, list) and 0 < len(series) < MAX_COLUMNS:
        if not all(isinstance(item, dict) and isinstance(item.get("data"), list) and len(item["data"]) == len(labels) for item in series):
            return ""
        columns = ["Label", *(item.get("label", "Value") for item in series)]
        rows = [[label, *(item["data"][index] for item in series)] for index, label in enumerate(labels)]
    if not isinstance(columns, list) or not 0 < len(columns) <= MAX_COLUMNS or not isinstance(rows, list) or not 0 < len(rows) <= MAX_ROWS:
        return ""
    if not all(isinstance(row, list) and len(row) == len(columns) for row in rows):
        return ""
    cells = [[_chart_cell(value) for value in row] for row in [columns, *rows]]
    if any(None in row for row in cells):
        return ""
    return markdown_table(cells[0], cells[1:])


_SVG_TAGS = {tag.lower(): tag for tag in (
    "svg g path rect circle ellipse line polyline polygon text tspan title desc defs linearGradient radialGradient stop clipPath"
).split()}
_SVG_ATTRS = {attr.lower(): attr for attr in (
    "id viewBox preserveAspectRatio x y x1 y1 x2 y2 cx cy r rx ry width height d points transform opacity "
    "fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray "
    "text-anchor dominant-baseline font-family font-size font-weight dx dy gradientUnits gradientTransform "
    "offset stop-color stop-opacity clip-path clipPathUnits"
).split()}
_SVG_URL = re.compile(r"url\(#[\w.:-]{1,120}\)")


class StaticSvg:
    def __init__(self):
        self.parts = []
        self.stack = []
        self.size = 0

    def _append(self, text):
        if self.size <= MAX_INLINE_BYTES:
            self.size += len(text.encode("utf-8"))
            self.parts.append(text)

    def start(self, tag, attrs):
        safe = _SVG_TAGS.get(tag, "") if not self.stack or self.stack[-1][1] else ""
        self.stack.append((tag, safe))
        if not safe:
            return
        fields = ['xmlns="http://www.w3.org/2000/svg"'] if len(self.stack) == 1 else []
        for key, value in attrs.items():
            if key not in _SVG_ATTRS or len(value) > 48_000:
                continue
            if re.search(r"[()\\:]", value) and not (
                key in ("fill", "stroke", "clip-path") and _SVG_URL.fullmatch(value) or
                key in ("transform", "gradienttransform", "fill", "stroke", "stop-color") and
                re.fullmatch(r"[A-Za-z0-9.,%() +\-]+", value) and "url" not in value.lower()
            ):
                continue
            fields.append(f'{_SVG_ATTRS[key]}="{escape(value, quote=True)}"')
        self._append("<" + " ".join([safe, *fields]) + ">")

    def end(self, tag):
        for index in range(len(self.stack) - 1, -1, -1):
            if self.stack[index][0] == tag:
                for _, safe in reversed(self.stack[index:]):
                    if safe:
                        self._append(f"</{safe}>")
                del self.stack[index:]
                break

    def text(self, text):
        if self.stack and self.stack[-1][1] in ("title", "desc", "text", "tspan"):
            self._append(escape(text))

    def image(self):
        if self.size <= MAX_INLINE_BYTES:
            return {"mime": "image/svg+xml", "base64": base64.b64encode("".join(self.parts).encode("utf-8")).decode("ascii")}
