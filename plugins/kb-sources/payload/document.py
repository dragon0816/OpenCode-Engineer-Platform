"""BI document operations with explicit byte inputs and bounded results."""

import base64
import json
import re
import runpy
import sys
from pathlib import Path


def process(operation, args, data, call, stream_assets=False):
    from catalog import project
    from convert import SOURCE_BYTES, ConversionError, convert
    from dashboard import run as dashboard
    from extract import plan
    from recipes import records
    from staging import card_identity
    from worktree import INPUT_BYTES, replay


    def recognize(page, mime, image):
        return call("bi.ocr", page=page, mime=mime, base64=base64.b64encode(image).decode("ascii"))

    try:
        if len(data) > (INPUT_BYTES if operation == "worktree" else SOURCE_BYTES):
            raise ConversionError("limit")
        if operation == "convert":
            result = convert(args[0], data, args[1], recognize, remove_clutter=args[2:] != ["keep-clutter"])
        elif operation == "convert-bundle":
            script = Path(__file__).with_name("convert-skill") / "convert.py"
            result = runpy.run_path(str(script))["run"](args[0], data, args[1], recognize, args[2:] != ["keep-clutter"])
        elif operation == "convert-custom":
            # Code only runs in the AppContainer. The host passes the trusted reader output
            # through a second source handle rather than exposing host files or credentials.
            from oep_plugin import read_source
            folder = Path(__file__).with_name("owner-convert")
            sys.path.insert(0, str(folder))
            projection = json.loads(read_source(args[1]))
            try:
                result = runpy.run_path(str(folder / "convert.py"))["convert"](args[0], data, projection)
            except Exception as error:
                return {"error": "script-failed", "detail": script_detail(error, folder)}
            problem = script_output(result)
            if problem:
                return {"error": "script-output", "detail": problem}
        elif operation == "plan":
            result = plan(json.loads(data))
        elif operation == "rules":
            result = records(**json.loads(data))
        elif operation == "worktree":
            result = replay(**json.loads(data))
        elif operation == "schema":
            result = [schema for path, document in json.loads(data) for schema in project(path, document)]
        elif operation == "identities":
            result = [card_identity(entity_type, name) for entity_type, name in json.loads(data)]
        elif operation == "dashboard":
            result = dashboard(**json.loads(data))
        else:
            raise ValueError("format")
        if stream_assets and operation in ("convert-bundle", "convert-custom"):
            markdown = "\n".join(section["text"] for section in result.get("sections", result.get("segments", [])))
            referenced = set(re.findall(r"(?:bi-asset:image:|assets/image-)([1-9][0-9]{0,2})(?=[.)>\s])", markdown))
            for image in result.get("images", []):
                embedded = image.pop("embedded", None)
                if embedded and image["asset"].removeprefix("image:") in referenced:
                    try:
                        image["handle"] = call("bi.asset", **embedded)["handle"]
                    except Exception:
                        # Retain the reference. The host will report the unavailable asset.
                        pass
        payload = {"result": result}
    except ConversionError as error:
        payload = {"error": str(error)}
    except UnicodeError:
        payload = {"error": "encoding"}
    except ValueError as error:
        payload = {"error": "limit" if str(error) == "limit" else "invalid"}
    except Exception:
        payload = {"error": "invalid"}
    return payload


SCRIPT_DETAIL = 300
PATH_PREFIX = re.compile(r"(?:[A-Za-z]:)?(?:[\\/][^\\/\s'\"<>|]+)+[\\/]")


def script_detail(error, folder):
    """Describe an owner script failure: exception type, message and the line in the owner's files, without paths."""
    import traceback

    where = ""
    if isinstance(error, SyntaxError) and error.filename:
        where = f" ({Path(error.filename).name} line {error.lineno})"
    else:
        root = folder.resolve()
        for frame in reversed(traceback.extract_tb(error.__traceback__)):
            try:
                name = Path(frame.filename).resolve().relative_to(root).as_posix()
            except (OSError, ValueError):
                continue
            where = f" ({name} line {frame.lineno})"
            break
    text = PATH_PREFIX.sub("", " ".join(str(error).split()))
    if isinstance(error, SyntaxError):
        text = PATH_PREFIX.sub("", error.msg or "")
    if isinstance(error, KeyError):
        text = "missing key " + text
    return (type(error).__name__ + (": " + text if text else "") + where)[:SCRIPT_DETAIL]


def script_output(result):
    """Name the first part of an owner script's return value that does not have the expected shape."""
    if not isinstance(result, dict):
        return "result: expected a dict with sections"
    sections = result.get("sections")
    if not isinstance(sections, list):
        return "sections: expected a list"
    for index, section in enumerate(sections):
        if not isinstance(section, dict):
            return f"sections[{index}]: expected a dict"
        for key in ("locator", "text"):
            if not isinstance(section.get(key), str):
                return f"sections[{index}].{key}: expected a string"
    images = result.get("images", [])
    if not isinstance(images, list):
        return "images: expected a list"
    try:
        json.dumps(result)
    except (TypeError, ValueError):
        return "result: not JSON"
    return None


def run(input):
    from oep_plugin import call, read_source

    return process(input["operation"], input["args"], read_source(input["source"]), call, input.get("streamAssets", False))
