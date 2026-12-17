"""Synthetic worker for the generic Application calls (Knowledge pipeline design §6.2). No real data."""
import json
import time
from pathlib import Path

from oep_plugin import BrokerError, call


def run(input):
    runtime = Path(__file__).resolve().parent.parent
    inbox = runtime / "workspace" / "input"
    out = runtime / "workspace" / "output"
    result = {}
    if inbox.is_dir():
        result["staging"] = json.loads((inbox / "staging.json").read_text("utf-8"))
        result["files"] = sorted(str(path.relative_to(inbox)).replace("\\", "/") for path in inbox.rglob("*") if path.is_file())
        result["texts"] = {name: (inbox / name).read_text("utf-8") for name in result["files"]
                           if name.endswith(".txt") or name.endswith(".md")}
    if input.get("quiet"):
        return {"staging": result.get("staging")}
    op = input.get("op")

    def attempt(method, **params):
        try:
            return call(method, **params)
        except BrokerError as error:
            return {"error": str(error)}

    if input.get("format") == "oep.app.tool/v1":
        # An agent tool job (design §5): report what was staged and that writes are refused.
        args = input.get("args", {})
        if args.get("sleep"):
            time.sleep(args["sleep"])
        result["input"] = {key: value for key, value in input.items() if key != "args"}
        result["args"] = args
        result["apply"] = attempt("repo.apply", expectedHead=input.get("head"))
        result["write"] = attempt("data.write", path="note.txt", text="synthetic")
        if input.get("repository"):
            result["read"] = attempt("repo.read", path="notes.txt")
        return result
    if op == "commit":
        for name, text in input.get("files", {}).items():
            path = out / "repo" / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, "utf-8")
        if input.get("remove"):
            (out / "repo.remove").write_text("\n".join(input["remove"]), "utf-8")
        params = {"expectedHead": input.get("head")}
        if input.get("message"):
            params["message"] = input["message"]
        result["apply"] = attempt("repo.apply", **params)
        if input.get("index") and "head" in result["apply"]:
            path = out / "repo" / ".index" / "summary.json"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(input["index"], "utf-8")
            result["index"] = attempt("repo.apply", expectedHead=result["apply"]["head"])
    elif op == "read":
        result["read"] = attempt("repo.read", path=input["path"], offset=input.get("offset", 0))
    elif op == "files":
        path = out / "files" / "part-1.md"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(input["text"], "utf-8")
    elif op == "sleep":
        time.sleep(input["seconds"])
    return result
