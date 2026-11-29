"""OCR for sandbox Python through OEP's documents.ocr host call.

The sandbox has no network. OEP runs Windows OCR on the host, and uses the company Gateway image model only when the
assistant runs on the Gateway and the model probe passed. Each call sends one PNG or JPEG image (at most 10 MB).

    from oep_ocr import recognize
    page = recognize(open("input/form.png", "rb").read())
    for line in page["lines"]:
        print(line["text"], line["box"])   # box is [x, y, width, height] in pixels, or None for model text
"""

import base64

_page = 0


def _mime(data):
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    raise ValueError("oep_ocr reads PNG or JPEG images")


def recognize(data):
    """Returns {"status", "text", "lines": [{"text", "box"}], "width", "height", "engine", "warning"}."""
    global _page
    if isinstance(data, str):
        with open(data, "rb") as handle:
            data = handle.read()
    from oep_plugin import call  # Provided by the sandbox bootstrap.

    _page += 1
    reply = call("documents.ocr", page=_page, mime=_mime(data), base64=base64.b64encode(data).decode("ascii"))
    lines = reply.get("lines") or [{"text": text, "box": None} for text in (reply.get("text") or "").splitlines() if text.strip()]
    return {
        "status": reply.get("status"),
        "text": reply.get("text") or "\n".join(line["text"] for line in lines),
        "lines": [{"text": line["text"], "box": line.get("box")} for line in lines],
        "width": reply.get("width"),
        "height": reply.get("height"),
        "engine": (reply.get("ocr") or {}).get("engine"),
        "warning": reply.get("warning"),
    }
