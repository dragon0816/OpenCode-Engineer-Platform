"""Read the bounded signature and sender from explicitly selected mail files.

Signature boundaries adapted from AEP src/capabilities/business_cards/signatures.py.
Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a
"""

import email.policy
import re
import struct
from email.parser import BytesParser, HeaderParser
from email.utils import parseaddr
from html.parser import HTMLParser
from pathlib import Path


QUOTED = re.compile(
    r"^\s*(?:>|From:|寄件者[:：]|-{3,}\s*Original Message|_{10,}|On .{4,200} wrote:|Sent from my|從我的)",
    re.I,
)
SIGN_OFF = re.compile(
    r"^\s*(?:--|best regards|kind regards|regards|best|thanks|thank you|br|cheers|"
    r"sincerely|敬祝.*|順頌.*|謝謝.*|感謝.*|祝\s*\S{0,6}|以上.*)[,，.!！]?\s*$",
    re.I,
)
CONTACT = re.compile(r"(?:\+?\d[\d\s\-()#]{6,}|@|tel|ext|mobile|phone|fax|分機|電話|手機)", re.I)


class MailText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.hidden = 0

    def handle_starttag(self, tag, _attributes):
        if tag in ("head", "style", "script", "blockquote"):
            self.hidden += 1
        if tag in ("br", "div", "p", "tr", "li") and not self.hidden:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in ("head", "style", "script", "blockquote") and self.hidden:
            self.hidden -= 1
        if tag in ("div", "p", "tr", "li") and not self.hidden:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def html_text(body):
    parser = MailText()
    parser.feed(body)
    return "".join(parser.parts)


def signature_block(body):
    own = []
    for line in body.splitlines():
        if QUOTED.match(line):
            break
        own.append(line.rstrip())
    start = next((index + 1 for index in range(len(own) - 1, max(-1, len(own) - 40), -1)
                  if SIGN_OFF.match(own[index])), None)
    block = [line for line in (own[start:] if start is not None else own[-16:]) if line.strip()][:16]
    if len(block) < 2 or not any(CONTACT.search(line) for line in block):
        return ""
    return "\n".join(block)[:1200]


class CompoundFile:
    """Read root streams from a bounded OLE compound file."""

    FREE = 0xFFFFFFFF
    END = 0xFFFFFFFE

    def __init__(self, data):
        if data[:8] != bytes.fromhex("d0cf11e0a1b11ae1") or len(data) < 512:
            raise ValueError("Invalid MSG container")
        shift, mini_shift = struct.unpack_from("<HH", data, 30)
        if data[28:30] != b"\xfe\xff" or shift not in (9, 12) or mini_shift != 6:
            raise ValueError("Unsupported MSG sectors")
        self.size = 1 << shift
        self.data = data
        self.count = len(data) // self.size - 1
        fat_count, directory = struct.unpack_from("<II", data, 44)
        threshold, mini_start, mini_count, difat, difat_count = struct.unpack_from("<IIIII", data, 56)
        if threshold != 4096 or max(fat_count, mini_count, difat_count) > self.count:
            raise ValueError("Invalid MSG allocation")
        fat_sectors = list(self.words(data[76:512]))
        seen = set()
        for _ in range(difat_count):
            if difat in seen:
                raise ValueError("MSG allocation cycle")
            seen.add(difat)
            *entries, difat = self.words(self.sector(difat))
            fat_sectors.extend(entries)
        self.fat = []
        for sector in [part for part in fat_sectors if part != self.FREE][:fat_count]:
            self.fat.extend(self.words(self.sector(sector)))
        self.directory = self.chain(directory, self.fat, self.sector)
        root = self.entry(0)
        if root[1] != 5:
            raise ValueError("MSG root storage missing")
        self.mini_store = self.chain(root[5], self.fat, self.sector, root[6])
        self.mini_fat = self.words(self.chain(mini_start, self.fat, self.sector, mini_count * self.size))
        stack, seen = [root[4]], set()
        self.streams = {}
        self.storages = set()
        while stack:
            index = stack.pop()
            if index == self.FREE:
                continue
            if index in seen:
                raise ValueError("MSG directory cycle")
            seen.add(index)
            name, kind, left, right, _child, start, size = self.entry(index)
            stack.extend((left, right))
            if kind == 2:
                self.streams[name.casefold()] = (start, size)
            elif kind == 1:
                self.storages.add(name.casefold())

    @staticmethod
    def words(data):
        return tuple(item[0] for item in struct.iter_unpack("<I", data))

    def sector(self, index):
        if index >= self.count:
            raise ValueError("Invalid MSG sector")
        return self.data[(index + 1) * self.size:(index + 2) * self.size]

    def mini_sector(self, index):
        data = self.mini_store[index * 64:(index + 1) * 64]
        if len(data) != 64:
            raise ValueError("Invalid MSG mini sector")
        return data

    def chain(self, index, table, read, size=None):
        data, seen = bytearray(), set()
        while index != self.END and (size is None or len(data) < size):
            if index in seen or index >= len(table) or len(data) >= len(self.data):
                raise ValueError("Invalid MSG stream")
            seen.add(index)
            data.extend(read(index))
            index = table[index]
        if size is not None and len(data) < size:
            raise ValueError("Truncated MSG stream")
        return bytes(data[:size])

    def entry(self, index):
        start = index * 128
        if start + 128 > len(self.directory):
            raise ValueError("Invalid MSG directory")
        entry = self.directory[start:start + 128]
        length, kind = struct.unpack_from("<HB", entry, 64)
        if not 2 <= length <= 64 or length % 2:
            raise ValueError("Invalid MSG property name")
        name = entry[:length - 2].decode("utf-16-le")
        links = struct.unpack_from("<III", entry, 68)
        sector, size = struct.unpack_from("<IQ", entry, 116)
        return name, kind, *links, sector, size

    def stream(self, code):
        return self.named_stream("__substg1.0_" + code)

    def named_stream(self, name):
        stream = self.streams.get(name.casefold())
        if stream is None:
            return b""
        start, size = stream
        if size < 4096:
            return self.chain(start, self.mini_fat, self.mini_sector, size)
        return self.chain(start, self.fat, self.sector, size)

    def text(self, code):
        return (self.stream(code + "001F").decode("utf-16-le") or
                self.stream(code + "001E").decode("cp1252", errors="replace")).rstrip("\0")


def read_message(path):
    if path.suffix == ".eml":
        message = BytesParser(policy=email.policy.default).parsebytes(path.read_bytes())
        body = message.get_body(preferencelist=("plain", "html"))
        text = body.get_content(errors="replace") if body else ""
        return str(message.get("From", "")), html_text(text) if body and body.get_content_subtype() == "html" else text
    message = CompoundFile(path.read_bytes())
    headers = HeaderParser().parsestr(message.text("007D"))
    sender = headers.get("From") or message.text("5D01") or message.text("0C1F")
    text = message.text("1000")
    if not text:
        text = html_text(message.stream("10130102").decode("utf-8", errors="replace"))
    return sender, text


def run(names):
    root = Path(__file__).resolve().parent.parent / "workspace" / "input"
    messages = []
    skipped = 0
    for name in names:
        try:
            sender, body = read_message(root / name)
            name, address = parseaddr(sender)
            signature = signature_block(body)
            if signature:
                messages.append({"name": name[:120], "email": address[:200], "signature": signature})
            else:
                skipped += 1
        except (ValueError, TypeError, LookupError, OSError):
            skipped += 1
    return {"messages": messages, "skipped": skipped}
