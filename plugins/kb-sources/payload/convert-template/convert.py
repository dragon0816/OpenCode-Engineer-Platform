"""Conversion Skill template.

OEP runs this file in the Knowledge-Base Application's sandbox after its built-in readers have read the source.
The sandbox has no network access and cannot read your files. You can import the Python standard library,
pypdf, pypdfium2 and other .py files in this Skill's folder.

Entry point
    convert(kind, data, projection) -> dict

    kind        "text", "html", "pdf", "image", "docx", "pptx", "xlsx" or another source kind
    data        the original file as bytes
    projection  {"sections": [{"locator": "page:1", "text": "Markdown..."}, ...], "assets": [...]}
                what the built-in readers produced, one section per page, slide, sheet or text unit

Return {"sections": [...]} with the same locators: one entry per section you keep, each with its Markdown "text".
Do not add locators. You may leave out a section to make it empty.

If the script raises an error or returns another shape, the conversion check shows the error type, its message
and the line in this folder. Fix it, import the Skill again and convert again.
"""

import re


def convert(kind, data, projection):
    for section in projection["sections"]:
        section["text"] = tidy(section["text"])
    return {"sections": projection["sections"]}


def tidy(text):
    # Worked example: turn a line such as "SPEC: Operating range" into a level-2 heading,
    # and collapse runs of blank lines. Replace it with your own rules.
    text = re.sub(r"^SPEC:\s*(.+)$", r"## \1", text, flags=re.MULTILINE)
    return re.sub(r"\n{3,}", "\n\n", text)
