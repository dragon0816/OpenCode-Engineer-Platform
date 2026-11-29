"""Read, normalize and aggregate tabular test results as lists of dicts."""

import collections
import csv
import io
import json
import math
from .text import detect_encoding

_sum, _min, _max = sum, min, max
_PASS = frozenset(("pass", "passed", "ok", "success", "succeeded", "true", "1", "y", "yes"))
_FAIL = frozenset(("fail", "failed", "error", "ng", "false", "0", "n", "no", "abort", "aborted", "timeout"))


def to_number(value):
    """Convert "1,234.5", "12%", "3e-4" to a number; leave anything else unchanged."""
    if isinstance(value, (int, float)) or value is None or isinstance(value, bool):
        return value
    text = str(value).strip().replace(",", "")
    percent = text.endswith("%")
    if percent:
        text = text[:-1]
    try:
        number = int(text) if text.lstrip("+-").isdigit() else float(text)
    except ValueError:
        return value
    if isinstance(number, float) and not math.isfinite(number):
        return value
    return number / 100 if percent else number


def read_csv(path, encoding=None, delimiter=None, numbers=True):
    """Read CSV or TSV into rows. The delimiter is sniffed when omitted."""
    encoding = encoding or detect_encoding(path)
    with open(path, "r", encoding=encoding, errors="replace", newline="") as handle:
        sample = handle.read(64 * 1024)
        handle.seek(0)
        if delimiter is None:
            try:
                delimiter = csv.Sniffer().sniff(sample, delimiters=",\t;|").delimiter
            except csv.Error:
                delimiter = ","
        reader = csv.DictReader(handle, delimiter=delimiter)
        rows = []
        for row in reader:
            row.pop(None, None)
            rows.append({key.strip(): (to_number(value) if numbers else value) for key, value in row.items() if key is not None})
        return rows


def flatten(record, separator=".", prefix=""):
    """Flatten nested dicts; lists of scalars become "a; b", lists of dicts are indexed."""
    flat = {}
    for key, value in record.items():
        name = f"{prefix}{separator}{key}" if prefix else str(key)
        if isinstance(value, dict):
            flat.update(flatten(value, separator, name))
        elif isinstance(value, list):
            if all(not isinstance(item, (dict, list)) for item in value):
                flat[name] = "; ".join("" if item is None else str(item) for item in value)
            else:
                for index, item in enumerate(value):
                    if isinstance(item, dict):
                        flat.update(flatten(item, separator, f"{name}[{index}]"))
                    else:
                        flat[f"{name}[{index}]"] = item
        else:
            flat[name] = value
    return flat


def _records(data):
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        lists = [value for value in data.values() if isinstance(value, list) and value and all(isinstance(item, dict) for item in value)]
        if len(lists) == 1:
            return lists[0]
        return [data]
    raise ValueError("JSON must hold an object or a list of objects")


def read_json(path, encoding=None, flat=True):
    """Read a JSON document into rows. A top-level list, or an object holding one list of objects, becomes the rows."""
    encoding = encoding or detect_encoding(path)
    with open(path, "r", encoding=encoding) as handle:
        rows = _records(json.load(handle))
    return [flatten(row) if flat and isinstance(row, dict) else row for row in rows]


def read_jsonl(path, encoding=None, flat=True):
    """Read JSON Lines (one object per line), skipping blank lines."""
    encoding = encoding or detect_encoding(path)
    rows = []
    with open(path, "r", encoding=encoding) as handle:
        for text in handle:
            if text.strip():
                value = json.loads(text)
                rows.append(flatten(value) if flat and isinstance(value, dict) else value)
    return rows


def columns(rows):
    """Column names in first-seen order."""
    seen = {}
    for row in rows:
        for key in row:
            seen.setdefault(key, None)
    return list(seen)


def normalize(rows, numbers=True, rename=None, keep=None):
    """Flatten rows, apply a {old: new} rename, keep selected columns and convert numeric text."""
    rename = rename or {}
    result = []
    for row in rows:
        flat = flatten(row) if isinstance(row, dict) else {"value": row}
        flat = {rename.get(key, key): (to_number(value) if numbers else value) for key, value in flat.items()}
        if keep is not None:
            flat = {key: flat.get(key) for key in keep}
        result.append(flat)
    return result


def where(rows, predicate=None, **equals):
    """Filter rows by a function and/or exact column values."""
    return [row for row in rows if (predicate is None or predicate(row)) and all(row.get(k) == v for k, v in equals.items())]


def merge(*tables, source="source", names=None):
    """Concatenate several row lists and label each row with its source table."""
    merged = []
    for index, table in enumerate(tables):
        label = names[index] if names else index + 1
        merged.extend({source: label, **row} for row in table)
    return merged


def aggregate(rows, by=(), count="count", sum=(), mean=(), min=(), max=()):  # noqa: A002 - mirrors SQL names
    """Group rows by columns and compute count, sum, mean, min and max of numeric columns.

    Rows are consumed once and only per-group totals are kept, so a generator from iter_extract works for huge logs.
    """
    by = [by] if isinstance(by, str) else list(by)
    sums, means, mins, maxs = list(sum), list(mean), list(min), list(max)
    numeric = set(sums) | set(means) | set(mins) | set(maxs)
    groups = collections.OrderedDict()
    for row in rows:
        key = tuple(row.get(column) for column in by)
        state = groups.get(key)
        if state is None:
            state = groups[key] = {"count": 0, "values": {column: [0, 0, None, None] for column in numeric}}
        state["count"] += 1
        for column in numeric:
            value = to_number(row.get(column))
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                total = state["values"][column]
                total[0] += value
                total[1] += 1
                total[2] = value if total[2] is None else _min(total[2], value)
                total[3] = value if total[3] is None else _max(total[3], value)
    result = []
    for key, state in groups.items():
        out = dict(zip(by, key))
        if count:
            out[count] = state["count"]
        for column in sums:
            out[f"{column}_sum"] = state["values"][column][0]
        for column in means:
            total, seen = state["values"][column][:2]
            out[f"{column}_mean"] = total / seen if seen else None
        for column in mins:
            out[f"{column}_min"] = state["values"][column][2]
        for column in maxs:
            out[f"{column}_max"] = state["values"][column][3]
        result.append(out)
    return result


def pass_fail(rows, field, by=(), passed=_PASS, failed=_FAIL):
    """Count pass, fail and other results, overall and per group, with a pass rate over decided rows.

    Rows are consumed once, keeping only counters, so a generator from iter_extract works for huge logs.
    """
    by = [by] if isinstance(by, str) else list(by)
    groups = collections.OrderedDict()
    for row in rows:
        tally = groups.setdefault(tuple(row.get(key) for key in by), collections.Counter())
        value = str(row.get(field, "")).strip().lower()
        tally["passed" if value in passed else "failed" if value in failed else "other"] += 1
    summary = []
    for key, tally in groups.items():
        decided = tally["passed"] + tally["failed"]
        summary.append({**dict(zip(by, key)), "total": tally["passed"] + tally["failed"] + tally["other"], "passed": tally["passed"],
                        "failed": tally["failed"], "other": tally["other"],
                        "pass_rate": round(tally["passed"] / decided, 4) if decided else None})
    return summary


def to_dataframe(rows):
    """Return a pandas DataFrame when the data pack is available."""
    try:
        import pandas
    except ImportError as error:
        raise RuntimeError("pandas is not available in this environment") from error
    return pandas.DataFrame.from_records(rows)


def rows_to_csv_text(rows, header=None):
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=header or columns(rows), extrasaction="ignore", lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    return buffer.getvalue()
