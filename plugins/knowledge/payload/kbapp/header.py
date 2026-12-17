"""The strict YAML subset of card and Skill headers (design §2.1).

The standard library has no YAML parser and an Application may not ship compiled files, so headers use a subset that
this module parses and that any YAML reader reads the same way:

- block mappings ``key: value`` and block lists ``- item`` / ``- key: value``, indented by two spaces;
- inline lists of plain values ``[a, b]``; values may be double-quoted; ``#`` starts a comment only after a space
  outside quotes (or at the start of a line);
- every value is a string (``Quoted`` marks a double-quoted one); a key with no value and no nested block is ``None``;
- nothing else: flow mappings, anchors, aliases, tags, single quotes, multi-line scalars, tabs and duplicate keys are
  refused with the line number.
"""

import re

from .reasons import Refusal

KEY = re.compile(r"([A-Za-z0-9_][A-Za-z0-9_-]*):(?= |$)")
INDICATORS = set("-?:,[]{}#&*!|>'\"%@`")
UNSUPPORTED_START = {
    "{": "flow mappings { }",
    "&": "anchors (&)",
    "*": "aliases (*)",
    "!": "tags (!)",
    "|": "multi-line values (|)",
    ">": "multi-line values (>)",
    "'": "single-quoted values",
    "%": "directives (%)",
    "@": "the reserved character @",
    "`": "the reserved character `",
    "?": "complex keys (?)",
}
ESCAPES = {'"': '"', "\\": "\\", "/": "/", "n": "\n", "t": "\t", "r": "\r"}
BOOL_NULL = {"y", "n", "yes", "no", "on", "off", "true", "false", "null", "~"}
NUMBER = re.compile(
    r"[-+]?(?:"
    r"(?:0|[1-9][0-9_]*)"
    r"|0[0-7_]+|0o[0-7]+|0x[0-9a-fA-F_]+|0b[01_]+"
    r"|[1-9][0-9_]*(?::[0-5]?[0-9])+(?:\.[0-9_]*)?"
    r"|(?:[0-9][0-9_]*)?\.[0-9_]*(?:[eE][-+]?[0-9]+)?"
    r"|[0-9]+(?:\.[0-9]*)?[eE][-+]?[0-9]+"
    r"|\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN)"
    r")"
)
DATE = re.compile(r"\d{4}-\d\d?-\d\d?")


class Quoted(str):
    """A value that was double-quoted in the header (so ``"true"`` is not a boolean)."""


def _error(line, detail):
    raise Refusal("header-syntax", line=line, detail=detail)


def normalize_text(data):
    """Decode UTF-8 bytes (an optional BOM is dropped) and turn CRLF and CR into LF."""
    if isinstance(data, bytes):
        try:
            data = data.decode("utf-8")
        except UnicodeDecodeError:
            raise Refusal("header-encoding") from None
    if data.startswith("﻿"):
        data = data[1:]
    return data.replace("\r\n", "\n").replace("\r", "\n")


def split_front_matter(text):
    """Split normalized text into (header lines, body text, line number of the body's first line)."""
    lines = text.split("\n")
    if not lines or lines[0] != "---":
        raise Refusal("header-missing")
    for index in range(1, len(lines)):
        if lines[index] == "---":
            return lines[1:index], "\n".join(lines[index + 1:]), index + 2
    raise Refusal("header-unclosed")


class _Line:
    __slots__ = ("number", "indent", "content")

    def __init__(self, number, indent, content):
        self.number = number
        self.indent = indent
        self.content = content


def _tokenize(lines, first):
    tokens = []
    for offset, raw in enumerate(lines):
        number = first + offset
        if "\t" in raw:
            raise Refusal("header-tab", line=number)
        if raw.rstrip(" ") == "":
            continue
        content = raw.lstrip(" ")
        indent = len(raw) - len(content)
        if content.startswith("#"):
            continue
        if indent % 2:
            raise Refusal("header-indent", line=number)
        if content in ("---", "...") and indent == 0:
            raise Refusal("header-unsupported", line=number, construct="document markers")
        tokens.append(_Line(number, indent, content.rstrip(" ")))
    return tokens


def _rest_is_comment(rest, number):
    if rest.strip(" ") and not re.match(r" +#", rest):
        _error(number, "unexpected text after the value")


def _quoted(text, start, number):
    """Parse a double-quoted string at text[start] == '"'; return (value, index after the closing quote)."""
    out = []
    index = start + 1
    while index < len(text):
        char = text[index]
        if char == '"':
            return Quoted("".join(out)), index + 1
        if char == "\\":
            index += 1
            if index >= len(text):
                break
            escape = text[index]
            if escape in ESCAPES:
                out.append(ESCAPES[escape])
            elif escape == "u" and re.fullmatch(r"[0-9a-fA-F]{4}", text[index + 1:index + 5]):
                code = int(text[index + 1:index + 5], 16)
                if 0xD800 <= code <= 0xDFFF:
                    _error(number, "surrogate escapes are not supported")
                out.append(chr(code))
                index += 4
            else:
                _error(number, "unsupported escape \\" + escape)
        elif ord(char) < 0x20 or char == "\x7f":
            _error(number, "control characters must be escaped")
        else:
            out.append(char)
        index += 1
    _error(number, "the double-quoted value is not closed")


def _plain_checks(value, number, flow):
    if not value:
        _error(number, "empty value")
    if ": " in value or value.endswith(":"):
        _error(number, "a value containing ': ' or ending with ':' must be double-quoted")
    if flow and any(char in value for char in "[]{}"):
        raise Refusal("header-unsupported", line=number, construct="nested lists or mappings")
    for char in value:
        if ord(char) < 0x20 or char == "\x7f":
            _error(number, "control characters are not allowed")


def _start_check(text, number):
    first = text[0]
    if first in UNSUPPORTED_START:
        raise Refusal("header-unsupported", line=number, construct=UNSUPPORTED_START[first])
    if first in ",]}":
        _error(number, "a value may not start with " + first)
    if first == "-" and (len(text) == 1 or text[1] == " "):
        _error(number, "a list must start on its own line under its key")


def _inline_list(text, number):
    items = []
    index = 1
    expect_item = True
    while True:
        while index < len(text) and text[index] == " ":
            index += 1
        if index >= len(text):
            _error(number, "the inline list is not closed with ]")
        char = text[index]
        if char == "]":
            if items and expect_item:
                _error(number, "a comma must be followed by a value")
            return items, index + 1
        if not expect_item:
            if char != ",":
                _error(number, "separate inline list values with commas")
            index += 1
            expect_item = True
            continue
        if char == '"':
            value, index = _quoted(text, index, number)
        else:
            if char == "[":
                raise Refusal("header-unsupported", line=number, construct="nested lists")
            if char == ",":
                _error(number, "empty value in the inline list")
            _start_check(text[index:], number)
            end = index
            while end < len(text) and text[end] not in ",]":
                if text[end] == "#" and text[end - 1] == " ":
                    _error(number, "the inline list is not closed with ]")
                end += 1
            value = text[index:end].rstrip(" ")
            _plain_checks(value, number, True)
            index = end
        items.append(value)
        expect_item = False


def _value(text, number):
    """Parse the value after ``key: `` or ``- ``; return a string or a list of strings."""
    text = text.lstrip(" ")
    if not text or text.startswith("#"):
        return None
    if text[0] == '"':
        value, end = _quoted(text, 0, number)
        _rest_is_comment(text[end:], number)
        return value
    if text[0] == "[":
        items, end = _inline_list(text, number)
        _rest_is_comment(text[end:], number)
        return items
    _start_check(text, number)
    cut = text.find(" #")
    value = (text if cut < 0 else text[:cut]).rstrip(" ")
    _plain_checks(value, number, False)
    return value


class _Parser:
    def __init__(self, tokens):
        self.tokens = tokens
        self.index = 0

    def peek(self):
        return self.tokens[self.index] if self.index < len(self.tokens) else None

    def block(self, indent):
        token = self.peek()
        if token.indent != indent:
            raise Refusal("header-indent", line=token.number)
        if token.content == "-" or token.content.startswith("- "):
            return self.sequence(indent)
        return self.mapping(indent, {})

    def entry(self, mapping, text, number, indent):
        """Parse ``key: value`` (text) into mapping; a nested block must sit at indent + 2."""
        match = KEY.match(text)
        if not match:
            if text[0] in UNSUPPORTED_START:
                raise Refusal("header-unsupported", line=number, construct=UNSUPPORTED_START[text[0]])
            _error(number, "expected key: value")
        key = match.group(1)
        if key in mapping:
            raise Refusal("header-duplicate", line=number, key=key)
        value = _value(text[match.end():], number)
        following = self.peek()
        if following is not None and following.indent > indent:
            if value is not None:
                _error(following.number, "multi-line values are not supported; put the value on one line")
            if following.indent != indent + 2:
                raise Refusal("header-indent", line=following.number)
            value = self.block(indent + 2)
        mapping[key] = value

    def mapping(self, indent, mapping):
        while True:
            token = self.peek()
            if token is None or token.indent < indent:
                return mapping
            if token.indent > indent:
                raise Refusal("header-indent", line=token.number)
            if token.content == "-" or token.content.startswith("- "):
                _error(token.number, "indent list items by two spaces under their key")
            self.index += 1
            self.entry(mapping, token.content, token.number, indent)

    def sequence(self, indent):
        items = []
        while True:
            token = self.peek()
            if token is None or token.indent < indent:
                return items
            if token.indent > indent:
                raise Refusal("header-indent", line=token.number)
            if token.content == "-":
                raise Refusal("header-unsupported", line=token.number, construct="an empty list item")
            if not token.content.startswith("- "):
                _error(token.number, "expected a list item starting with '- '")
            self.index += 1
            item = token.content[2:]
            if item.startswith(" "):
                raise Refusal("header-indent", line=token.number)
            if KEY.match(item):
                mapping = {}
                self.entry(mapping, item, token.number, indent + 2)
                items.append(self.mapping(indent + 2, mapping))
            else:
                value = _value(item, token.number)
                following = self.peek()
                if following is not None and following.indent > indent:
                    _error(following.number, "multi-line values are not supported; put the value on one line")
                items.append(value)


def parse_header(lines, first_line=2):
    """Parse header lines (without the --- lines); ``first_line`` is the file line number of lines[0]."""
    tokens = _tokenize(lines, first_line)
    if not tokens:
        return {}
    parser = _Parser(tokens)
    token = parser.peek()
    if token.indent != 0:
        raise Refusal("header-indent", line=token.number)
    if token.content == "-" or token.content.startswith("- "):
        _error(token.number, "the header must be a mapping of keys")
    result = parser.mapping(0, {})
    if parser.peek() is not None:
        raise Refusal("header-indent", line=parser.peek().number)
    return result


def parse_document(data):
    """Parse a Markdown file with a header: return (header mapping, body text, first body line number)."""
    text = normalize_text(data)
    lines, body, body_line = split_front_matter(text)
    return parse_header(lines, 2), body, body_line


# Writer ---------------------------------------------------------------------------------------------------------


def needs_quotes(value, flow=False):
    """True when a value must be double-quoted so every YAML reader reads the same string (§2.1)."""
    if value == "" or value != value.strip(" ") or value[0] in INDICATORS:
        return True
    if ": " in value or " #" in value or value.endswith(":"):
        return True
    if value.lower() in BOOL_NULL or value in ("=", "<<"):
        return True
    if NUMBER.fullmatch(value) or DATE.match(value):
        return True
    if any(ord(char) < 0x20 or char == "\x7f" for char in value):
        return True
    if flow and any(char in value for char in ",[]{}"):
        return True
    return False


def quote(value):
    out = ['"']
    for char in value:
        if char in ('"', "\\"):
            out.append("\\" + char)
        elif char == "\n":
            out.append("\\n")
        elif char == "\t":
            out.append("\\t")
        elif char == "\r":
            out.append("\\r")
        elif ord(char) < 0x20 or char == "\x7f" or 0xD800 <= ord(char) <= 0xDFFF:
            out.append("\\u%04x" % ord(char))
        else:
            out.append(char)
    out.append('"')
    return "".join(out)


def _scalar(value, flow=False):
    if not isinstance(value, str):
        raise TypeError("header values must be strings")
    return quote(value) if needs_quotes(value, flow) else value


def _key(key):
    if not KEY.fullmatch(key + ":"):
        raise ValueError("invalid header key " + repr(key))
    return key


def _dump(value, indent, out, key=None):
    pad = " " * indent
    prefix = pad + (_key(key) + ":" if key is not None else "")
    if isinstance(value, dict):
        if not value:
            raise ValueError("empty mappings cannot be written in the header subset")
        if key is not None:
            out.append(prefix)
        inner = indent + 2 if key is not None else indent
        for name, item in value.items():
            _dump(item, inner, out, name)
    elif isinstance(value, list) and value and all(isinstance(item, dict) for item in value):
        out.append(prefix)
        for item in value:
            lines = []
            for name, field in item.items():
                _dump(field, indent + 4, lines, name)
            first = lines[0][indent + 4:]
            out.append(pad + "  - " + first)
            out.extend(lines[1:])
    elif isinstance(value, list):
        out.append(prefix + " [" + ", ".join(_scalar(item, flow=True) for item in value) + "]")
    else:
        out.append(prefix + " " + _scalar(value))


def dump_header(mapping):
    """Write a mapping in the header subset (without the --- lines), ending with a newline."""
    out = []
    _dump(mapping, 0, out)
    return "\n".join(out) + "\n"
