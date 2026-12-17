"""Small text rules shared by the card check, the Skill check and the index."""

import re
import unicodedata

LINE_BREAKS = re.compile(r"[\n\r\u0085  ]")
CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def norm(value):
    """The comparison form of a tag value or name: Unicode NFC, trimmed (design §2.2)."""
    return unicodedata.normalize("NFC", value).strip()


def one_line(value, low, high):
    """True when value is one line (no breaks or control characters) of low..high characters after trimming."""
    if not isinstance(value, str):
        return False
    stripped = value.strip()
    return low <= len(stripped) <= high and not LINE_BREAKS.search(value) and not CONTROL.search(value)


def safe_line(value, limit=200):
    """A display-safe single line: control characters and line breaks become spaces, cut to ``limit``."""
    cleaned = CONTROL.sub(" ", LINE_BREAKS.sub(" ", str(value)))
    cleaned = "".join(" " if unicodedata.category(char) in ("Cc", "Cf", "Zl", "Zp") else char for char in cleaned)
    return cleaned.strip()[:limit]
