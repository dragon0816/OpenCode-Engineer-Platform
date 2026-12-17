"""A synthetic Application worker that calls the generic worker methods documents.ocr and models.generate."""
import base64
import random
import struct
import zlib


def noise_png(width, height, seed):
    """A PNG of random pixels: large (over the 256 KiB frame once encoded) and without readable text."""
    generator = random.Random(seed)
    rows = b"".join(b"\x00" + bytes(generator.getrandbits(8) for _ in range(width * 3)) for _ in range(height))

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows, 1)) + chunk(b"IEND", b"")


def run(input):
    from oep_plugin import BrokerError, call

    def attempt(method, **params):
        try:
            return {"ok": call(method, **params)}
        except BrokerError as error:
            return {"error": str(error)}

    mode = input.get("mode")
    if mode == "ocr":
        image = noise_png(480, 360, 7)
        encoded = base64.b64encode(image).decode("ascii")
        return {
            "frameBytes": len(encoded),
            "first": attempt("documents.ocr", page=1, mime="image/png", base64=encoded),
            "alias": attempt("bi.ocr", page=2, mime="image/png", base64=encoded),
            "repeat": attempt("documents.ocr", page=1, mime="image/png", base64=encoded),
            "tooFar": attempt("documents.ocr", page=121, mime="image/png", base64=encoded),
            "wrongType": attempt("documents.ocr", page=122, mime="image/tiff", base64=encoded),
        }
    if mode == "generate":
        return {
            "answer": attempt("models.generate", system="Return a card.", user=input.get("user", "text")),
            "tooLong": attempt("models.generate", system="Return a card.", user="too long"),
        }
    return {}
