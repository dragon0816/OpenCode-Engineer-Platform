"""The job folder core stages for a worker job (design §6.2.1).

Core stages into ``<stage>/workspace``: ``input/`` (the design's ``in/``, read-only) and ``output/`` (``out/``)::

    input/staging.json            {picks: {<handle>: {kind, files, skipped}}, outputs, repo?: {id, head, skipped}, repos?}
    input/picks/<handle>/...      files and folders the user picked (files.pick)
    input/outputs/<handle>/...    earlier job outputs and helper outputs
    input/repo/...                the named paths of the KB repository, read-only (kb.json, skill/, cards/, .index/)
    input/repos/<id>/...          oep_kb_list: the staged paths (.index/summary.json) of every granted KB
    output/files/...              this job's output; becomes an output handle later jobs may stage
    output/repo/...               files repo.apply moves into the repository
    output/repo.remove            repository paths repo.apply removes, one per line (UTF-8)

All layout names live here, so a change in core's staging is a change in this file only.
"""

import json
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


def long_path(path):
    """A Windows drive path with the ``\\\\?\\`` long-path prefix; other paths as they are.

    Job folders nest deep (``input/outputs/<handle>/cards/<sha256>/<n>/<card>.md``) and pass 260 characters under a
    normal data folder; without the prefix Windows cannot open such a path and the walk skipped the files. Only SQLite
    gets the plain form (``plain_path``, kbapp/db.py).
    """
    text = str(path)
    if os.name != "nt" or text.startswith("\\\\"):
        return Path(text)
    absolute = os.path.abspath(text)
    if len(absolute) > 2 and absolute[1] == ":":
        return Path("\\\\?\\" + absolute)
    return Path(text)


def default_root():
    """The job folder: ``OEP_APP_JOB`` when core sets it, else the stage's ``workspace`` folder."""
    configured = os.environ.get(JOB_ENV)
    if configured:
        return long_path(configured)
    # kbapp/jobdir.py sits in <stage>/package/kbapp/.
    return long_path(Path(__file__).resolve().parent.parent.parent / "workspace")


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
        self.root = long_path(root) if root is not None else default_root()
        self.inputs = self.root / "input"
        self.repo = self.inputs / "repo"
        self.out = self.root / "output"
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
        """The staged ``.index/summary.json`` of a granted KB (tool jobs for every granted repository)."""
        return self.inputs / "repos" / _handle(kb_id) / ".index" / "summary.json"

    def staging(self):
        """``input/staging.json`` as core wrote it, or ``{}``."""
        try:
            value = json.loads((self.inputs / "staging.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        return value if isinstance(value, dict) else {}

    def skipped_links(self):
        """Names core skipped in picked folders (links and junctions are never followed), from staging.json."""
        names = []
        for entry in (self.staging().get("picks") or {}).values():
            if isinstance(entry, dict):
                names += [str(name) for name in entry.get("skipped") or []]
        return names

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
