"""List the files under owner-picked folders for BI conversion, without following links.

Input (stdin, JSON): {"roots": [{"path": "C:\\\\...", "kind": "file" | "folder"}], "limit": 2000, "depth": 32}
Output (stdout, JSON): {"entries": [{"root": 0, "path": "...", "rel": "a/b.pptx", "size": 123, "skip": null}],
                        "truncated": false}

A folder conversion skips hidden and system entries (Windows attributes, dot names and Office lock files) and
every reparse point (symbolic links and junctions), so a link can never lead the walk out of the picked folder.
Skipped entries are reported with a reason; a skipped folder is reported once and not entered.
"""

import json
import os
import stat
import sys

HIDDEN = getattr(stat, "FILE_ATTRIBUTE_HIDDEN", 0x2)
SYSTEM = getattr(stat, "FILE_ATTRIBUTE_SYSTEM", 0x4)
REPARSE = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)


def classify(entry):
    """Return (kind, skip): kind is "file", "folder" or None; skip is a reason or None."""
    try:
        info = entry.stat(follow_symlinks=False)
    except OSError:
        return None, "unreadable"
    attributes = getattr(info, "st_file_attributes", 0)
    if attributes & REPARSE or stat.S_ISLNK(info.st_mode):
        return ("folder" if attributes & 0x10 else "file"), "link"
    kind = "folder" if stat.S_ISDIR(info.st_mode) else "file" if stat.S_ISREG(info.st_mode) else None
    if kind is None:
        return None, "unreadable"
    if attributes & SYSTEM:
        return kind, "system"
    if attributes & HIDDEN or entry.name.startswith((".", "~$")):
        return kind, "hidden"
    return kind, None


def walk(roots, limit, depth):
    entries = []

    def add(**item):
        if len(entries) >= limit:
            raise OverflowError
        entries.append(item)

    try:
        for index, root in enumerate(roots):
            path = root["path"]
            if root["kind"] == "file":
                try:
                    size = os.stat(path).st_size
                    add(root=index, path=path, rel=os.path.basename(path), size=size, skip=None)
                except OSError:
                    add(root=index, path=path, rel=os.path.basename(path), size=0, skip="unreadable")
                continue
            pending = [(path, "", 0)]
            while pending:
                folder, prefix, level = pending.pop()
                try:
                    with os.scandir(folder) as listing:
                        children = sorted(listing, key=lambda item: item.name.casefold())
                except OSError:
                    add(root=index, path=folder, rel=prefix or ".", size=0, skip="unreadable")
                    continue
                folders = []
                for child in children:
                    rel = prefix + child.name
                    kind, skip = classify(child)
                    if kind is None and skip is None:
                        continue
                    if kind == "folder" and skip is None:
                        if level + 1 >= depth:
                            add(root=index, path=child.path, rel=rel + "/", size=0, skip="depth")
                        else:
                            folders.append((child.path, rel + "/", level + 1))
                        continue
                    if kind == "folder":
                        add(root=index, path=child.path, rel=rel + "/", size=0, skip=skip)
                        continue
                    size = 0
                    if skip is None:
                        try:
                            size = child.stat(follow_symlinks=False).st_size
                        except OSError:
                            skip = "unreadable"
                    add(root=index, path=child.path, rel=rel, size=size, skip=skip)
                # Depth first, in name order.
                pending.extend(reversed(folders))
        return {"entries": entries, "truncated": False}
    except OverflowError:
        return {"entries": entries, "truncated": True}


if __name__ == "__main__":
    try:
        request = json.loads(sys.stdin.buffer.read(1024 * 1024))
        roots = request["roots"]
        if not isinstance(roots, list) or not 0 < len(roots) <= 64 or not all(
                isinstance(root, dict) and root.get("kind") in ("file", "folder") and isinstance(root.get("path"), str)
                and os.path.isabs(root["path"]) for root in roots):
            raise ValueError("invalid roots")
        limit = min(max(int(request.get("limit", 2000)), 1), 10_000)
        depth = min(max(int(request.get("depth", 32)), 1), 64)
        sys.stdout.write(json.dumps(walk(roots, limit, depth), ensure_ascii=True))
    except Exception:
        sys.stderr.write("Could not list the selected folders.\n")
        sys.exit(1)
