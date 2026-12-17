"""The job folder core stages for a worker job (design §6.2).

Layout, relative to the job folder::

    in/picks/<handle>/...     files and folders the user picked (files.pick)
    in/outputs/<handle>/...   earlier job outputs and helper outputs
    in/repo/...               the named paths of the KB repository, read-only (kb.json, skill/, cards/, raw/, .index/)
    in/kbs/<kb-id>/summary.json   oep_kb_list: the .index/summary.json of every granted KB
    out/files/...             this job's output; becomes an output handle later jobs may stage
    out/repo/...              files repo.apply moves into the repository
    out/repo.remove           repository paths repo.apply removes, one per line (UTF-8)

All layout names live here, so a change in core's staging is a change in this file only.
"""

import os
from pathlib import Path

JOB_ENV = "OEP_APP_JOB"


def plain_path(path):
    """A drive path without the ``\\\\?\\`` long-path prefix.

    The worker's runtime path carries that prefix; SQLite reads a URI built from it as a network path, and inside the
    no-network sandbox that stalls for about 20 s (S0 pitfall, DECISIONS 2026-12-17).
    """
    text = str(path)
    if text.startswith("\\\\?\\UNC\\"):
        return Path("\\\\" + text[8:])
    if text.startswith("\\\\?\\"):
        return Path(text[4:])
    return Path(text)


def default_root():
    """The job folder: ``OEP_APP_JOB`` when core sets it, else the stage's ``workspace`` folder."""
    configured = os.environ.get(JOB_ENV)
    if configured:
        return plain_path(configured)
    # kbapp/jobdir.py sits in <stage>/package/kbapp/.
    return plain_path(Path(__file__).resolve().parent.parent.parent / "workspace")


def is_link(path):
    """True for symbolic links and junctions; picked folders are walked without following them."""
    try:
        if path.is_symlink():
            return True
        is_junction = getattr(path, "is_junction", None)
        return bool(is_junction and is_junction())
    except OSError:
        return True


def walk_files(root):
    """Yield (relative POSIX path, Path) for regular files under root, sorted, skipping links; and skipped names."""
    files = []
    skipped = []
    if not root.is_dir():
        return files, skipped
    stack = [root]
    while stack:
        folder = stack.pop()
        for entry in sorted(folder.iterdir(), key=lambda item: item.name):
            if is_link(entry):
                skipped.append(entry.relative_to(root).as_posix())
            elif entry.is_dir():
                stack.append(entry)
            elif entry.is_file():
                files.append((entry.relative_to(root).as_posix(), entry))
    files.sort(key=lambda item: item[0])
    return files, skipped


class Job:
    """Paths of one job folder."""

    def __init__(self, root=None):
        self.root = plain_path(root) if root is not None else default_root()
        self.inputs = self.root / "in"
        self.repo = self.inputs / "repo"
        self.out = self.root / "out"
        self.out_files = self.out / "files"
        self.out_repo = self.out / "repo"
        self.out_remove = self.out / "repo.remove"

    def pick(self, handle):
        return self.inputs / "picks" / _handle(handle)

    def output(self, handle):
        return self.inputs / "outputs" / _handle(handle)

    def staged(self, kind):
        """Names of the staged pick (``picks``) or output (``outputs``) handles, sorted."""
        folder = self.inputs / kind
        return sorted(entry.name for entry in folder.iterdir() if entry.is_dir()) if folder.is_dir() else []

    def summary(self, kb_id):
        return self.inputs / "kbs" / _handle(kb_id) / "summary.json"

    def write_out(self, relative, data):
        """Write a file under out/repo (relative is a repository path)."""
        return _write(self.out_repo, relative, data)

    def write_file(self, relative, data):
        """Write a file under out/files."""
        return _write(self.out_files, relative, data)

    def write_removals(self, paths):
        self.out.mkdir(parents=True, exist_ok=True)
        self.out_remove.write_text("".join(path + "\n" for path in sorted(set(paths))), encoding="utf-8")

    def clear_out_repo(self):
        """Forget files left in out/repo (core moves them on apply; this keeps the next apply clean)."""
        if self.out_repo.exists():
            for path in sorted(self.out_repo.rglob("*"), key=lambda item: len(item.parts), reverse=True):
                if path.is_file():
                    path.unlink()
                elif path.is_dir():
                    path.rmdir()
        if self.out_remove.exists():
            self.out_remove.unlink()


def _handle(value):
    text = str(value)
    if not text or text in (".", "..") or any(char in text for char in "/\\:") or len(text) > 200:
        raise ValueError("invalid handle")
    return text


def _write(base, relative, data):
    parts = relative.split("/")
    if not relative or any(part in ("", ".", "..") for part in parts) or "\\" in relative or ":" in relative:
        raise ValueError("invalid path " + relative)
    target = base.joinpath(*parts)
    target.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(data, str):
        data = data.encode("utf-8")
    target.write_bytes(data)
    return target
