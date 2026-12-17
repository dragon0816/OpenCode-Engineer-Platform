"""Commit messages and the undo state (design §3.3).

One run, one commit, with trailers ``Run: <id>`` and ``Kind: import | skill | undo | pull | settings``. 撤銷上一次 is available
only when HEAD is a ``Kind: import`` commit, so nothing extra is stored: the state comes from Git (core reads HEAD's
message and asks ``can_undo``; the page shows the button from it). Original file names go into the message body as
``- name`` lines on one line each, so no name can form a trailer.
"""

import re

from .text import safe_line

KINDS = ("import", "skill", "undo", "pull", "settings")  # settings: 設定 → 名稱與說明 (kb.json only)
RUN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
TRAILER = re.compile(r"([A-Za-z][A-Za-z0-9-]*): (.*)")


def valid_run(value):
    return isinstance(value, str) and bool(RUN.fullmatch(value))


def message(kind, run, subject, sections=()):
    """Build a commit message: subject, optional sections (title, [lines]), then the trailers."""
    if kind not in KINDS or not valid_run(run):
        raise ValueError("invalid kind or run")
    parts = [safe_line(subject, 120) or kind]
    for title, lines in sections:
        if lines:
            parts.append(safe_line(title, 120) + "\n" + "\n".join("- " + safe_line(line, 300) for line in lines))
    parts.append(f"Run: {run}\nKind: {kind}")
    return "\n\n".join(parts) + "\n"


def trailers(text):
    """The trailers of a commit message: the key/value lines of its last paragraph, when all lines are trailers."""
    paragraphs = [part for part in re.split(r"\n[ \t]*\n", text.replace("\r\n", "\n").strip("\n")) if part.strip()]
    if len(paragraphs) < 2:
        return {}
    result = {}
    for line in paragraphs[-1].split("\n"):
        match = TRAILER.fullmatch(line.strip())
        if not match:
            return {}
        result[match.group(1).lower()] = match.group(2).strip()
    return result


def kind_of(text):
    kind = trailers(text).get("kind")
    return kind if kind in KINDS else None


def can_undo(head_message):
    """True when HEAD is an import run's commit (so 撤銷上一次 may revert it once)."""
    return head_message is not None and kind_of(head_message) == "import"
