"""A fake core and bridge for the app's tests, faithful to design §6.2 until core lands.

- ``repo.apply { message?, expectedHead }`` moves out/repo/ into a real temporary Git repository and removes the
  paths in out/repo.remove; with ``message`` it commits (author OEP Knowledge) and returns ``{head}``; without it,
  only paths under ``.index/`` may be written. Refuses ``.git/``, a wrong ``expectedHead`` (``repo-changed``) and
  hand-edited tracked files (``repo-dirty``); a failed commit restores the working tree.
- ``repo.read { path, offset }`` returns one byte range ``{base64, offset, size}`` of a repository file.
- ``repo.revert`` is the page's undo: allowed only when HEAD is a ``Kind: import`` commit (``--abort`` on failure).
- ``models.generate { system, user }`` and ``documents.ocr { page, mime, base64 }`` are scripted; the OCR fake keeps
  today's bounds: PNG or JPEG of at most 10 MB, page numbers counting up to at most 120 per job.
"""

import base64
import os
import shutil
import subprocess
from pathlib import Path

import support  # noqa: F401
from kbapp.commit import can_undo
from kbapp.host import Budget, Host, HostError
from kbapp.jobdir import Job

AUTHOR = "OEP Knowledge <knowledge@oep.invalid>"
READ_RANGE = 4096


class FakeCore:
    def __init__(self, tmp, kb_id="example-kb"):
        self.tmp = Path(tmp)
        self.kb_id = kb_id
        self.repo = self.tmp / "repos" / kb_id
        self.repo.mkdir(parents=True)
        config = self.tmp / "gitconfig"
        config.write_text("", encoding="utf-8")
        self.env = dict(os.environ, GIT_CONFIG_GLOBAL=str(config), GIT_CONFIG_NOSYSTEM="1",
                        GIT_TERMINAL_PROMPT="0")
        self.git("init", "-q", "-b", "main")
        self.jobs = 0
        self.calls = []
        self.generate = None  # function(system, user) -> reply dict, or raises HostError
        self.ocr = None  # function(page, mime, data) -> reply dict
        self.ocr_last_page = 0
        self.ocr_mimes = []
        self.read_range = READ_RANGE

    # Git ---------------------------------------------------------------------------------------------------------

    def git(self, *args, check=True):
        result = subprocess.run(["git", "-c", "core.autocrlf=false", "-c", "user.name=OEP Knowledge",
                                 "-c", "user.email=knowledge@oep.invalid", *args],
                                cwd=self.repo, env=self.env, capture_output=True, text=True, encoding="utf-8")
        if check and result.returncode != 0:
            raise RuntimeError(result.stderr)
        return result

    def head(self):
        result = self.git("rev-parse", "--verify", "-q", "HEAD", check=False)
        return result.stdout.strip() or None

    def head_message(self):
        return self.git("log", "-1", "--format=%B").stdout if self.head() else None

    def log(self):
        if not self.head():
            return []
        return self.git("log", "--format=%H%x00%B%x01").stdout.split("\x01")[:-1]

    def dirty(self):
        status = self.git("status", "--porcelain", "--untracked-files=all").stdout
        return [line for line in status.splitlines() if not line[3:].startswith(".index/")]

    def tracked(self):
        return sorted(self.git("ls-files").stdout.split())

    def revert(self, expected_head):
        """The undo of §3.3, as core would run it for the page."""
        if self.head() != expected_head:
            raise HostError("repo-changed")
        if not can_undo(self.head_message()):
            raise HostError("undo-unavailable")
        if self.dirty():
            raise HostError("repo-dirty")
        reverted = self.head()
        result = self.git("revert", "--no-edit", "--no-commit", "HEAD", check=False)
        if result.returncode != 0:
            self.git("revert", "--abort", check=False)
            raise HostError("revert-failed")
        self.git("commit", "-q", "--author", AUTHOR, "-m", f"Undo {reverted[:12]}\n\nRun: undo-{reverted[:8]}\nKind: undo")
        return {"head": self.head()}

    # Jobs ----------------------------------------------------------------------------------------------------------

    def job(self, stage=("kb.json", "skill", "cards", "raw", ".index/index.sqlite"), picks=None, outputs=None):
        """A new job folder with the named repository paths staged under in/repo and the given picks and outputs."""
        self.jobs += 1
        root = self.tmp / "jobs" / str(self.jobs)
        job = Job(root)
        job.repo.mkdir(parents=True)
        for name in stage:
            source = self.repo / name
            if source.is_dir():
                shutil.copytree(source, job.repo / name)
            elif source.is_file():
                (job.repo / name).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, job.repo / name)
        for handle, files in (picks or {}).items():
            for relative, data in files.items():
                target = job.pick(handle) / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data if isinstance(data, bytes) else data.encode("utf-8"))
            job.pick(handle).mkdir(parents=True, exist_ok=True)
        for handle, source in (outputs or {}).items():
            shutil.copytree(source, job.output(handle))
        job.out.mkdir(parents=True, exist_ok=True)
        self.ocr_last_page = 0
        self.current = job
        return job

    def keep_output(self, job, name):
        """Keep a finished job's out/files as an output handle (a folder later jobs may stage)."""
        target = self.tmp / "handles" / name
        if job.out_files.exists():
            shutil.copytree(job.out_files, target)
        else:
            target.mkdir(parents=True)
        return target

    def host(self, budget=None):
        return Host(self.call, budget or Budget())

    # Calls ---------------------------------------------------------------------------------------------------------

    def call(self, method, **params):
        self.calls.append((method, params))
        if method == "progress.emit":
            # Core's rule (runtime.ts progress.emit): a whole percent, 0..99, never lower than the last in the job.
            percent = params.get("percent")
            last = getattr(self.current, "percent", 0) if hasattr(self, "current") else 0
            if not isinstance(percent, int) or percent < last or percent > 99:
                raise HostError("runtime-input")
            if hasattr(self, "current"):
                self.current.percent = percent
            return {}
        if method == "repo.apply":
            return self.apply(self.current, params.get("message"), params.get("expectedHead"))
        if method == "repo.read":
            return self.read(params["path"], params.get("offset", 0))
        if method == "models.generate":
            return self.generate(params["system"], params["user"])
        if method == "documents.ocr":
            return self.recognize(params)
        raise HostError("unknown-method")

    def apply(self, job, message, expected_head):
        if self.head() != expected_head:
            raise HostError("repo-changed")
        if self.dirty():
            raise HostError("repo-dirty")
        moved = []
        if job.out_repo.exists():
            for path in sorted(job.out_repo.rglob("*")):
                if path.is_file():
                    moved.append(path.relative_to(job.out_repo).as_posix())
        removals = []
        if job.out_remove.exists():
            removals = [line for line in job.out_remove.read_text(encoding="utf-8").splitlines() if line]
        for name in moved + removals:
            if name.split("/")[0] == ".git" or ".." in name.split("/"):
                raise HostError("repo-scope")
            if message is None and not name.startswith(".index/"):
                raise HostError("repo-scope")
        for name in moved:
            target = self.repo / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(job.out_repo / name), target)
        for name in removals:
            target = self.repo / name
            if target.exists():
                target.unlink()
        if job.out_repo.exists():
            shutil.rmtree(job.out_repo)
        if job.out_remove.exists():
            job.out_remove.unlink()
        if message is None:
            return {"head": self.head()}
        # Git trusts its stat cache: a file replaced by one of the same size within the same timestamp tick (a rename
        # to an equally long title right after the first commit) looked unchanged, and the commit failed with "nothing
        # to commit". Dropping the written paths from the cache makes `add` hash their content again.
        written = [name for name in moved if not name.startswith(".index/")]
        if written and self.head():
            self.git("rm", "-q", "--cached", "--ignore-unmatch", "--", *written)
        self.git("add", "-A")
        result = self.git("commit", "-q", "--author", AUTHOR, "-m", message, check=False)
        if result.returncode != 0:
            if self.head():
                self.git("reset", "-q", "--hard", "HEAD")
            self.git("clean", "-q", "-fd", "-e", ".index")
            raise HostError("commit-failed")
        return {"head": self.head()}

    def read(self, path, offset):
        if path.split("/")[0] == ".git":
            raise HostError("repo-scope")
        target = self.repo / path
        if not target.is_file():
            raise HostError("not-found")
        data = target.read_bytes()
        chunk = data[offset:offset + self.read_range]
        return {"base64": base64.b64encode(chunk).decode("ascii"), "offset": offset, "size": len(data)}

    def recognize(self, params):
        page, mime = params["page"], params["mime"]
        if not isinstance(page, int) or page <= self.ocr_last_page or page > 120:
            raise HostError("invalid-ocr-input")
        data = base64.b64decode(params["base64"])
        png = data[:8] == b"\x89PNG\r\n\x1a\n"
        jpeg = data[:3] == b"\xff\xd8\xff"
        if mime not in ("image/png", "image/jpeg") or len(data) > 10 * 1024 * 1024 or \
                not (png if mime == "image/png" else jpeg):
            raise HostError("invalid-ocr-image")
        self.ocr_last_page = page
        self.ocr_mimes.append(mime)
        return self.ocr(page, mime, data)
