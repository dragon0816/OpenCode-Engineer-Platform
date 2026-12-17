import json
import unittest

import fixtures
import support
from fakecore import FakeCore
from kbapp.convert import Ocr, convert, detect
from kbapp.convertjob import run_convert
from kbapp.host import Budget, Host
from kbapp.reasons import Refusal


class FakeOcrHost:
    """A host with only documents.ocr, enforcing the call's page sequence and image checks like core."""

    def __init__(self, reply=fixtures.default_ocr, budget=None):
        self.core = FakeCore.__new__(FakeCore)
        self.core.ocr = reply
        self.core.ocr_last_page = 0
        self.core.ocr_mimes = []
        self.host = Host(lambda method, **params: self.core.recognize(params), budget or Budget())


def run(name, data, reply=fixtures.default_ocr, state=None):
    fake = FakeOcrHost(reply)
    result = convert(name, data, Ocr(fake.host), state)
    return result, fake


class DetectTests(unittest.TestCase):
    def refused(self, name, data, code):
        with self.assertRaises(Refusal) as caught:
            detect(name, data)
        self.assertEqual(caught.exception.reason["code"], code)
        return caught.exception.reason

    def test_formats(self):
        self.assertEqual(detect("a.PDF", fixtures.pdf([("blank", None)])), "pdf")
        self.assertEqual(detect("a.png", fixtures.png()), "png")
        self.assertEqual(detect("a.jpg", fixtures.jpeg()), "jpeg")
        self.assertEqual(detect("mislabelled.jpg", fixtures.png()), "png")
        self.assertEqual(detect("a.docx", fixtures.docx()), "docx")
        self.assertEqual(detect("a.md", b"# x"), "text")
        self.assertEqual(detect("a.htm", b"<p>x</p>"), "html")

    def test_other_images_are_refused_with_the_reason(self):
        reason = self.refused("scan.tiff", b"II*\x00rest", "raw-image-format")
        self.assertEqual(reason["zh-TW"], "請先把圖片轉成 PNG 或 JPEG")
        self.refused("scan.png", b"MM\x00*rest", "raw-image-format")
        self.refused("a.gif", b"GIF89a....", "raw-image-format")
        self.refused("a.bmp", b"BM......", "raw-image-format")
        self.refused("a.webp", b"RIFF\x00\x00\x00\x00WEBPVP8 ", "raw-image-format")
        self.refused("a.heic", b"\x00\x00\x00\x18ftypheic", "raw-image-format")
        self.refused("a.tif", b"not really an image", "raw-image-format")

    def test_unsupported(self):
        self.refused("tool.exe", b"MZ....", "raw-unsupported")
        self.refused("old.doc", b"\xd0\xcf\x11\xe0", "raw-unsupported")
        self.refused("noext", b"abc", "raw-unsupported")


class TextFormatTests(unittest.TestCase):
    def test_text_encodings(self):
        self.assertEqual(run("a.txt", "﻿line one\r\n\r\n\r\n\r\nline two  \n".encode("utf-8"))[0]["text"],
                         "line one\n\nline two")
        self.assertEqual(run("a.txt", "儀器校正".encode("cp950"))[0]["text"], "儀器校正")
        self.assertEqual(run("a.txt", "utf16 text".encode("utf-16"))[0]["text"], "utf16 text")

    def test_empty_text_is_rejected(self):
        with self.assertRaises(Refusal) as caught:
            run("a.txt", b"  \n\n ")
        self.assertEqual(caught.exception.reason["code"], "raw-no-text")
        self.assertEqual(caught.exception.reason["zh-TW"], "這個檔案沒有可讀的文字")

    def test_html(self):
        html = (b"<html><head><title>t</title><script>var x = 1;</script></head><body><h2>Specs</h2>"
                b"<p>Calibration&nbsp;every <b>18</b> months.</p><table><tr><td>A</td><td>B</td></tr></table>"
                b"<ul><li>one</li><li>two</li></ul></body></html>")
        text = run("a.html", html)[0]["text"]
        self.assertIn("## Specs", text)
        self.assertIn("Calibration every 18 months.", text)
        self.assertIn("A | B", text)
        self.assertIn("- one", text)
        self.assertNotIn("var x", text)

    def test_docx(self):
        text = run("a.docx", fixtures.docx())[0]["text"]
        self.assertEqual(text, "# X100 overview\n\nCalibration interval: 18 months.\n\nProperty | Value\nWeight | 2 kg")

    def test_xlsx(self):
        text = run("a.xlsx", fixtures.xlsx())[0]["text"]
        self.assertEqual(text, "## Sheet: Specs\nModel | Interval\nX100 | 18 | TRUE")

    def test_pptx_slide_order(self):
        text = run("a.pptx", fixtures.pptx())[0]["text"]
        self.assertEqual(text, "## Slide 1\nFirst slide\n\n## Slide 2\nSecond slide")

    def test_damaged_office_file(self):
        with self.assertRaises(Refusal) as caught:
            run("a.docx", b"PK\x03\x04 not a zip")
        self.assertEqual(caught.exception.reason["code"], "raw-unreadable")


    def test_office_part_larger_than_its_header_says_is_refused(self):
        # The zip header's size is not trusted: a part that expands past the limit is refused, whatever it claims.
        import struct
        from unittest import mock
        from kbapp.convert import office
        data = bytearray(fixtures.docx())
        real = 0
        for signature, offset in ((b"PK\x03\x04", 22), (b"PK\x01\x02", 24)):
            at = data.find(signature)
            while at >= 0:
                name_at = at + (30 if signature == b"PK\x03\x04" else 46)
                if data[name_at:name_at + 17] == b"word/document.xml":
                    real = struct.unpack_from("<I", data, at + offset)[0]
                    struct.pack_into("<I", data, at + offset, 64)  # claims 64 bytes
                at = data.find(signature, at + 4)
        self.assertGreater(real, 64)
        with mock.patch.object(office, "PART_BYTES", 128):
            with self.assertRaises(Refusal) as caught:
                run("a.docx", bytes(data))
        self.assertEqual(caught.exception.reason["code"], "raw-unreadable")

    def test_damaged_pdf_page_refuses_the_file_only(self):
        # Regression: an error pypdfium2 raised for one page ended the whole conversion job.
        from unittest import mock
        import pypdfium2
        with mock.patch.object(pypdfium2.PdfDocument, "get_page", side_effect=pypdfium2.PdfiumError("synthetic")):
            with self.assertRaises(Refusal) as caught:
                run("a.pdf", fixtures.pdf([("text", "Synthetic X100 calibration interval text")]))
        self.assertEqual(caught.exception.reason["code"], "raw-unreadable")
        with mock.patch("kbapp.convert.pdf.Pdf._render", side_effect=RuntimeError("synthetic render failure")):
            with self.assertRaises(Refusal) as caught:
                run("scan.pdf", fixtures.pdf([("image", None)]))
        self.assertEqual(caught.exception.reason["code"], "raw-unreadable")


class OcrTests(unittest.TestCase):
    def test_text_layer_pdf_needs_no_ocr(self):
        result, fake = run("a.pdf", fixtures.pdf([("text", "Synthetic X100 calibration interval text")] * 2))
        self.assertEqual(result["status"], "done")
        self.assertEqual(fake.core.ocr_mimes, [])
        self.assertTrue(result["text"].startswith("[Page 1]\nSynthetic X100"))
        self.assertIn("[Page 2]\n", result["text"])
        self.assertNotIn("[OCR", result["text"])

    def test_scanned_pdf_is_read_with_ocr_and_marked(self):
        result, fake = run("scan.pdf", fixtures.pdf([("image", None), ("image", None)]))
        self.assertEqual(fake.core.ocr_mimes, ["image/png", "image/png"])
        self.assertEqual(result["ocrPages"], 2)
        self.assertIn("[Page 1] [OCR: Windows.Media.Ocr (en-US)]\nSynthetic scanned text for reading 1.",
                      result["text"])
        self.assertIn("[Page 2] [OCR: Windows.Media.Ocr (en-US)]\nSynthetic scanned text for reading 2.",
                      result["text"])

    def test_mixed_pdf_is_decided_page_by_page(self):
        result, fake = run("mixed.pdf", fixtures.pdf([("text", "Synthetic text layer page with plenty of words"),
                                                      ("image", None), ("blank", None)]))
        self.assertEqual(len(fake.core.ocr_mimes), 1)  # the blank page without images is not sent
        self.assertIn("[Page 1]\nSynthetic text layer page", result["text"])
        self.assertIn("[Page 2] [OCR: Windows.Media.Ocr (en-US)]\nSynthetic scanned text for reading 1.",
                      result["text"])
        self.assertIn("[Page 3]", result["text"])

    def test_png_and_jpeg_are_sent_as_they_are(self):
        result, fake = run("photo.png", fixtures.png())
        self.assertEqual(fake.core.ocr_mimes, ["image/png"])
        self.assertTrue(result["text"].startswith("[OCR: Windows.Media.Ocr (en-US)]\n"))
        result, fake = run("photo.jpeg", fixtures.jpeg(), reply=lambda page, mime, data: fixtures.ocr_reply(
            page, engine="vision-model", warning="local-low-text"))
        self.assertEqual(fake.core.ocr_mimes, ["image/jpeg"])
        self.assertTrue(result["text"].startswith("[OCR: vision-model] [warning: local-low-text]\n"))

    def test_large_image_is_refused(self):
        with self.assertRaises(Refusal) as caught:
            run("big.png", fixtures.png() + b"\x00" * (10 * 1024 * 1024))
        self.assertEqual(caught.exception.reason["code"], "raw-image-size")

    def test_blank_scan_is_rejected_with_the_ocr_warning(self):
        with self.assertRaises(Refusal) as caught:
            run("blank.pdf", fixtures.pdf([("image", None)]), reply=lambda page, mime, data: fixtures.ocr_reply(page, ""))
        self.assertEqual(caught.exception.reason["code"], "raw-no-text")
        self.assertIn("local-unavailable", caught.exception.reason["zh-TW"])
        with self.assertRaises(Refusal):
            run("blank.png", fixtures.png(), reply=lambda page, mime, data: fixtures.ocr_reply(page, ""))

    def test_vision_budget_warning_is_marked(self):
        result, _ = run("a.pdf", fixtures.pdf([("image", None)]),
                        reply=lambda page, mime, data: fixtures.ocr_reply(page, "local reading", warning="vision-budget"))
        self.assertIn("[Page 1] [OCR: Windows.Media.Ocr (en-US)] [warning: vision-budget]", result["text"])

    def test_ocr_page_numbers_count_up_per_job(self):
        fake = FakeOcrHost()
        ocr = Ocr(fake.host)
        convert("a.png", fixtures.png(), ocr)
        convert("b.pdf", fixtures.pdf([("image", None), ("image", None)]), ocr)
        self.assertEqual(ocr.used, 3)
        self.assertEqual(fake.core.ocr_last_page, 3)

    def test_ocr_stops_at_120_pages_and_resumes(self):
        data = fixtures.pdf([("image", None)] * 123)
        fake = FakeOcrHost()
        first = convert("long.pdf", data, Ocr(fake.host))
        self.assertEqual(first["status"], "partial")
        self.assertEqual(first["state"]["next"], 120)
        self.assertEqual(fake.core.ocr_last_page, 120)
        second_host = FakeOcrHost()
        second = convert("long.pdf", data, Ocr(second_host.host), first["state"])
        self.assertEqual(second["status"], "done")
        self.assertEqual(second["ocrPages"], 123)
        self.assertEqual(second_host.core.ocr_last_page, 3)
        self.assertIn("[Page 123] [OCR:", second["text"])
        self.assertEqual(second["text"].count("[OCR:"), 123)

    def test_budget_ends_a_scan_at_a_page_boundary(self):
        fake = FakeOcrHost(budget=Budget(max_calls=12, reserve_calls=2))
        result = convert("scan.pdf", fixtures.pdf([("image", None)] * 15), Ocr(fake.host))
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["state"]["next"], 10)
        self.assertEqual(len(result["state"]["pages"]), 10)


@unittest.skipUnless(support.git_available(), "Git is needed for the fake repository")
class ConvertJobTests(support.TempDir):
    def test_long_scan_split_across_jobs(self):
        core = FakeCore(self.tmp)
        core.ocr = fixtures.default_ocr
        scan = fixtures.pdf([("image", None)] * 125)
        picks = {"p": {"a.txt": support.RAW_A, "scan.pdf": scan, "b.tif": b"II*\x00x", "c.txt": support.RAW_B}}
        job = core.job(stage=(), picks=picks)
        first = run_convert(job, core.host(), {"run": "r", "picks": ["p"]})
        self.assertFalse(first["done"])
        self.assertEqual(first["ocrPagesThisJob"], 120)
        handle = core.keep_output(job, "c1")
        job = core.job(stage=(), picks=picks, outputs={"c1": handle})
        second = run_convert(job, core.host(), {"run": "r", "picks": ["p"], "previous": "c1"})
        self.assertTrue(second["done"], second)
        self.assertEqual(second["ocrPagesThisJob"], 5)
        self.assertEqual(sorted(entry["name"] for entry in second["converted"]), ["a.txt", "c.txt", "scan.pdf"])
        self.assertEqual(second["rejected"][0]["reason"]["code"], "raw-image-format")
        scan_entry = [entry for entry in second["converted"] if entry["name"] == "scan.pdf"][0]
        text = (job.out_files / "text" / (scan_entry["sha256"] + ".txt")).read_text(encoding="utf-8")
        self.assertEqual(text.count("[OCR:"), 125)
        self.assertTrue((job.out_files / "text" / (support.SHA_A + ".txt")).is_file())  # carried forward
        state = json.loads((job.out_files / "convert.json").read_text(encoding="utf-8"))
        self.assertIsNone(state["partial"])

    def test_skip_cards_in_path_two(self):
        core = FakeCore(self.tmp)
        picks = {"p": {"card.md": support.card_text(), "notes.md": b"# Synthetic notes\n\nSome text.\n"}}
        job = core.job(stage=(), picks=picks)
        result = run_convert(job, core.host(), {"run": "r", "picks": ["p"], "skipCards": True})
        self.assertEqual([entry["name"] for entry in result["converted"]], ["notes.md"])


if __name__ == "__main__":
    unittest.main()
