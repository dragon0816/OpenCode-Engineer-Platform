"""Raw-file identity and names (design §3.2).

Raw files are identified by SHA-256: a file whose SHA-256 is already in the KB is not stored again, whatever its name.
A new raw file is stored as ``raw/<first 12 hex of SHA-256>[-<stem>].<ext>``; the prefix grows to 16, then 20
characters (and on by 4) when a different SHA-256 already holds it.
"""

import hashlib
import re

PREFIX = re.compile(r"([0-9a-f]{12,64})(?=[-.])")
EXTENSION = re.compile(r"[a-z0-9]{1,10}")


def sha256_file(path, chunk=1024 * 1024):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        while True:
            block = handle.read(chunk)
            if not block:
                return digest.hexdigest()
            digest.update(block)


def split_name(original):
    """Return (stem, ext) of an original file name, per the safe-name rules."""
    name = re.split(r"[\\/]", original)[-1]
    if "." in name:
        rest, ext = name.rsplit(".", 1)
        ext = ext.lower()
        if not EXTENSION.fullmatch(ext):
            ext = "bin"
    else:
        rest, ext = name, "bin"
    stem = re.sub(r"[^a-z0-9]+", "-", rest.lower()).strip("-")[:60].strip("-")
    return stem, ext


def name_prefix(path):
    """The hex prefix of a stored raw file name (raw/<prefix>-stem.ext), or None."""
    match = PREFIX.match(path.rsplit("/", 1)[-1])
    return match.group(1) if match else None


def raw_name(sha, original, taken):
    """A new raw path for ``sha``. ``taken`` maps hex prefixes already used to their SHA-256 (updated in place)."""
    stem, ext = split_name(original)
    for length in range(12, 65, 4):
        prefix = sha[:length]
        # Taken: another SHA-256 starts with the prefix, or another stored name's prefix does (a name that does
        # not match its content's hash, after a hand edit, still blocks its prefix).
        clash = any(other != sha and (other.startswith(prefix) or used.startswith(prefix))
                    for used, other in taken.items())
        if not clash:
            taken[prefix] = sha
            return "raw/" + prefix + ("-" + stem if stem else "") + "." + ext
    raise ValueError("no free raw name")  # only two identical SHA-256 values could get here


MEDIA_TYPES = {
    "txt": "text/plain", "md": "text/markdown", "markdown": "text/markdown", "html": "text/html", "htm": "text/html",
    "pdf": "application/pdf", "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "csv": "text/csv", "json": "application/json",
}


def media_type(path):
    ext = path.rsplit(".", 1)[-1].lower() if "." in path.rsplit("/", 1)[-1] else ""
    return MEDIA_TYPES.get(ext, "application/octet-stream")


def shown_name(path):
    """The stored raw file name as a person reads it: without the hash prefix (raw/<prefix>-stem.ext → stem.ext)."""
    base = path.rsplit("/", 1)[-1]
    prefix = name_prefix(path)
    if prefix and base.startswith(prefix + "-") and len(base) > len(prefix) + 1:
        return base[len(prefix) + 1:]
    return base
