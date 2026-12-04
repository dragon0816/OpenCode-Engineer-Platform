"""Compatibility entry point for the interim BI document panel."""

import base64
import io
import sys
from pathlib import Path

root = Path(__file__).resolve().parent
sys.path[:0] = [str(root.parents[1] / "plugins" / "bi-knowledge" / "payload"),
                str(root.parent / "office"), str(root.parent / "plugins")]

from bootstrap import call, receive, send
from document import process
from html_markdown import read
from reference_extractors import apply_limits, pdf_page_text, read_pdf


def web_read(data, kind, charset, limit):
    title = ""
    truncated = False
    if kind == "html":
        title, segments, _images, _removed_blocks = read(data, charset)
        text = "\n\n".join(segment["text"] for segment in segments)
    else:
        reader = read_pdf(io.BytesIO(data))
        if reader.metadata and isinstance(reader.metadata.title, str):
            title = reader.metadata.title[:300]
        parts = []
        used = 0
        for number, page in enumerate(reader.pages):
            if number == 30 or used > limit:
                truncated = True
                break
            text = pdf_page_text(page).strip()
            if text:
                parts.append(text[:limit + 1])
                used += len(text) + 2
        text = "\n\n".join(parts)
    return {"title": title, "text": text[:limit], "truncated": truncated or len(text) > limit}


if __name__ == "__main__":
    apply_limits()
    request = receive()
    data = base64.b64decode(request["base64"])
    if sys.argv[1] == "web-read":
        payload = {"result": web_read(data, sys.argv[2], sys.argv[3], int(sys.argv[4]))}
    else:
        payload = process(sys.argv[1], sys.argv[2:], data, call, request.get("streamAssets", False))
    send({"result": payload})
