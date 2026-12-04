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
            result = runpy.run_path(str(folder / "convert.py"))["convert"](args[0], data, projection)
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


def run(input):
    from oep_plugin import call, read_source

    return process(input["operation"], input["args"], read_source(input["source"]), call, input.get("streamAssets", False))
