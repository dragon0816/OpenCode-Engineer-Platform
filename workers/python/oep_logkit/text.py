"""Streaming helpers for large text logs."""

import codecs
import collections
import re
from pathlib import Path

_LEVELS = re.compile(r"\b(TRACE|DEBUG|INFO|NOTICE|WARN(?:ING)?|ERROR|FATAL|CRITICAL|FAIL(?:ED)?|PASS(?:ED)?|OK|SKIP(?:PED)?)\b",
                     re.IGNORECASE)
_TIMESTAMPS = (
    ("iso8601", re.compile(r"\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}")),
    ("slash-date", re.compile(r"\d{4}/\d{2}/\d{2} \d{2}:\d{2}:\d{2}")),
    ("time", re.compile(r"\b\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\b")),
)


def detect_encoding(path, sample_bytes=1 << 20):
    """Guess a text encoding from the BOM and a strict decode of the first megabyte."""
    with open(path, "rb") as handle:
        head = handle.read(sample_bytes)
    if head.startswith(codecs.BOM_UTF8):
        return "utf-8-sig"
    if head.startswith(codecs.BOM_UTF16_LE) or head.startswith(codecs.BOM_UTF16_BE):
        return "utf-16"
    for encoding in ("utf-8", "cp950"):
        try:
            # A multibyte character may be cut at the sample boundary.
            codecs.getincrementaldecoder(encoding)("strict").decode(head, final=False)
            return encoding
        except UnicodeDecodeError:
            continue
    return "latin-1"


def lines(path, encoding=None):
    """Yield (line_number, text) without loading the file. Undecodable bytes become U+FFFD."""
    encoding = encoding or detect_encoding(path)
    with open(path, "r", encoding=encoding, errors="replace", newline="") as handle:
        for number, text in enumerate(handle, 1):
            yield number, text.rstrip("\r\n")


def profile(path, sample=10, encoding=None):
    """Summarize a log before extracting: size, encoding, line count, level counts, timestamp style, head and tail."""
    encoding = encoding or detect_encoding(path)
    head = []
    tail = collections.deque(maxlen=sample)
    levels = collections.Counter()
    stamps = collections.Counter()
    total = 0
    longest = 0
    for number, text in lines(path, encoding):
        total = number
        longest = max(longest, len(text))
        if number <= sample:
            head.append(text[:500])
        tail.append(text[:500])
        match = _LEVELS.search(text)
        if match:
            levels[match.group(1).upper()] += 1
        if number <= 5000:
            for name, pattern in _TIMESTAMPS:
                if pattern.search(text):
                    stamps[name] += 1
                    break
    return {"path": str(path), "bytes": Path(path).stat().st_size, "encoding": encoding, "lines": total,
            "longest_line": longest, "levels": dict(levels.most_common()),
            "timestamp": stamps.most_common(1)[0][0] if stamps else None,
            "head": head, "tail": list(tail) if total > sample else []}


def _compile(pattern, flags=0):
    return pattern if isinstance(pattern, re.Pattern) else re.compile(pattern, flags)


def grep(path, pattern, flags=0, limit=None, encoding=None, invert=False):
    """Return matching lines as rows {"line": n, "text": ...}. Use limit to bound the result."""
    regex = _compile(pattern, flags)
    rows = []
    for number, text in lines(path, encoding):
        if bool(regex.search(text)) != invert:
            rows.append({"line": number, "text": text})
            if limit is not None and len(rows) >= limit:
                break
    return rows


def count(path, pattern, flags=0, encoding=None):
    """Count lines that match a pattern."""
    regex = _compile(pattern, flags)
    return sum(1 for _, text in lines(path, encoding) if regex.search(text))


def template_pattern(template):
    """Turn "{time} [{level}] {message}" into a regex with named groups. The last field takes the rest of the line."""
    parts = re.split(r"\{([A-Za-z_][A-Za-z0-9_]*)\}", template)
    names = parts[1::2]
    if not names or len(set(names)) != len(names):
        raise ValueError("A template needs unique {field} names")
    regex = ""
    for index, part in enumerate(parts):
        if index % 2 == 0:
            regex += re.escape(part).replace(r"\ ", r"\s+")
        else:
            regex += "(?P<%s>.*)" % part if index == len(parts) - 2 and not parts[-1] else "(?P<%s>.+?)" % part
    return re.compile("^" + regex + "$")


def iter_extract(path, pattern, flags=0, encoding=None, line_numbers=True):
    """Like extract, but yields rows one at a time. Use it with pass_fail or aggregate for very large logs."""
    if isinstance(pattern, str) and "(?P<" not in pattern and "{" in pattern:
        regex = template_pattern(pattern)
    else:
        regex = _compile(pattern, flags)
    if not regex.groupindex:
        raise ValueError("Use named groups (?P<name>...) or a {field} template")
    for number, text in lines(path, encoding):
        match = regex.search(text)
        if not match:
            continue
        row = {key: (value.strip() if isinstance(value, str) else value) for key, value in match.groupdict().items()}
        if line_numbers:
            row["line"] = number
        yield row


def extract(path, pattern, flags=0, limit=None, encoding=None, line_numbers=True):
    """Turn matching lines into rows from named groups. pattern is a regex with (?P<name>...) or a {field} template."""
    rows = []
    for row in iter_extract(path, pattern, flags, encoding, line_numbers):
        rows.append(row)
        if limit is not None and len(rows) >= limit:
            break
    return rows
