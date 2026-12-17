import hashlib
import json
import unittest

import support
from fakecore import FakeCore
from kbapp.commit import can_undo, kind_of
from kbapp.header import parse_document
from kbapp.host import HostError
from kbapp.place import init, looks_like_card, place

SKILL = support.SKILL
CARD_ID = "x100-calibration-interval"


def card(card_id=CARD_ID, sha=support.SHA_A, topic="calibration", product="X100"):
    return support.card_text(card_id=card_id, sha=sha, tags=f"  product: [{product}]\n  topic: [{topic}]\n")


@unittest.skipUnless(support.git_available(), "Git is needed for the fake repository")
class PlaceTests(support.TempDir):
    def setUp(self):
        super().setUp()
        self.core = FakeCore(self.tmp)
        job = self.core.job(stage=(), picks={"skill": {"SKILL.md": SKILL}})
        result = init(job, self.core.host(), {"run": "init-1", "skill": "skill", "id": "example-kb",
                                               "title": "Example instruments", "about": "Synthetic",
                                               "head": None, "created": "2026-12-17T00:00:00Z"})
        self.assertTrue(result["committed"], result)

    def place(self, request, picks=None, outputs=None):
        job = self.core.job(picks=picks, outputs=outputs)
        request = dict(request, head=request.get("head", self.core.head()))
        return place(job, self.core.host(), request)

    def import_cards(self, cards, raw, run="run-1"):
        picks = {"p1": dict(cards, **raw)}
        return self.place({"run": run, "kind": "import", "path": "import", "picks": ["p1"]}, picks=picks)

    def test_init_commit(self):
        self.assertEqual(self.core.tracked(), [".gitignore", "kb.json", "skill/SKILL.md"])
        self.assertEqual(kind_of(self.core.head_message()), "skill")
        self.assertFalse(can_undo(self.core.head_message()))
        kb = json.loads((self.core.repo / "kb.json").read_text(encoding="utf-8"))
        self.assertEqual(kb, {"format": "oep.kb/1", "id": "example-kb", "title": "Example instruments",
                              "about": "Synthetic", "created": "2026-12-17T00:00:00Z", "skillRaw": []})

    def test_import_path_two_places_cards_and_raw(self):
        result = self.import_cards({"cards/" + CARD_ID + ".md": card()},
                                   {"files/X100 User Manual.TXT": support.RAW_A})
        self.assertTrue(result["committed"], result)
        stored = "raw/" + support.SHA_A[:12] + "-x100-user-manual.txt"
        self.assertEqual(result["raw"]["stored"][0]["path"], stored)
        self.assertEqual((self.core.repo / stored).read_bytes(), support.RAW_A)
        header, _, _ = parse_document((self.core.repo / "cards" / (CARD_ID + ".md")).read_bytes())
        self.assertEqual(header["origin"], "import")
        self.assertEqual(header["raw"][0]["path"], stored)
        self.assertEqual(result["accepted"], [{"id": CARD_ID, "title": "X100 calibration interval", "status": "new"}])
        message = self.core.head_message()
        self.assertEqual(kind_of(message), "import")
        self.assertIn("X100 User Manual.TXT -> " + stored, message)
        self.assertIn("Run: run-1", message)
        self.assertTrue(can_undo(message))

    def test_input_origin_and_path_are_ignored(self):
        text = card().replace("tags:", "origin: skill\ntags:").replace(
            "    locator: p. 12", "    path: somewhere/else.txt\n    locator: p. 12")
        result = self.import_cards({CARD_ID + ".md": text}, {"a.txt": support.RAW_A})
        self.assertTrue(result["committed"], result)
        header, _, _ = parse_document((self.core.repo / "cards" / (CARD_ID + ".md")).read_bytes())
        self.assertEqual(header["origin"], "import")
        self.assertTrue(header["raw"][0]["path"].startswith("raw/" + support.SHA_A[:12]))

    def test_card_citing_unknown_raw_is_rejected_and_unused_raw_not_stored(self):
        result = self.import_cards({"a.md": card(card_id="a", sha="e" * 64)}, {"b.txt": support.RAW_B})
        self.assertFalse(result["committed"])
        self.assertEqual(result["rejected"][0]["reasons"][0]["code"], "card-raw-missing")
        self.assertEqual(result["raw"]["unused"][0]["name"], "b.txt")
        self.assertEqual(self.core.tracked(), [".gitignore", "kb.json", "skill/SKILL.md"])

    def test_nothing_accepted_makes_no_commit(self):
        head = self.core.head()
        result = self.import_cards({"bad.md": card(topic="color").replace("id: " + CARD_ID, "id: bad")},
                                   {"a.txt": support.RAW_A})
        self.assertFalse(result["committed"])
        self.assertEqual(self.core.head(), head)
        self.assertFalse([call for call in self.core.calls if call[0] == "repo.apply" and call[1].get("message")
                          and "Import" in call[1]["message"]])

    def test_raw_matched_by_hash_is_not_stored_twice(self):
        self.import_cards({CARD_ID + ".md": card()}, {"first name.txt": support.RAW_A}, run="run-1")
        first_path = "raw/" + support.SHA_A[:12] + "-first-name.txt"
        other = "x100-other"
        result = self.import_cards({other + ".md": card(card_id=other)}, {"renamed copy.txt": support.RAW_A},
                                   run="run-2")
        self.assertTrue(result["committed"], result)
        self.assertEqual(result["raw"]["stored"], [])
        header, _, _ = parse_document((self.core.repo / "cards" / (other + ".md")).read_bytes())
        self.assertEqual(header["raw"][0]["path"], first_path)
        self.assertEqual([p for p in self.core.tracked() if p.startswith("raw/")], [first_path])

    def test_card_may_cite_raw_already_in_kb_without_handing_it_in(self):
        self.import_cards({CARD_ID + ".md": card()}, {"a.txt": support.RAW_A}, run="run-1")
        result = self.import_cards({"x100-second.md": card(card_id="x100-second")}, {}, run="run-2")
        self.assertTrue(result["committed"], result)

    def test_prefix_collision_grows_the_name(self):
        # A raw file already holds the 12-character prefix of RAW_A's SHA-256 with different content.
        squatter = self.core.repo / "raw" / (support.SHA_A[:12] + "-other.txt")
        squatter.parent.mkdir()
        squatter.write_bytes(b"different synthetic bytes\n")
        self.core.git("add", "-A")
        self.core.git("commit", "-q", "-m", "Add a raw file\n\nRun: seed\nKind: import")
        result = self.import_cards({CARD_ID + ".md": card()}, {"a.txt": support.RAW_A})
        self.assertEqual(result["raw"]["stored"][0]["path"], "raw/" + support.SHA_A[:16] + "-a.txt")

    def test_reimport_with_same_id_updates(self):
        self.import_cards({CARD_ID + ".md": card()}, {"a.txt": support.RAW_A}, run="run-1")
        result = self.import_cards({CARD_ID + ".md": card(product="X100B")}, {}, run="run-2")
        self.assertEqual(result["accepted"][0]["status"], "updated")
        self.assertIn("X100B", (self.core.repo / "cards" / (CARD_ID + ".md")).read_text(encoding="utf-8"))

    def test_duplicate_ids_in_one_run(self):
        picks = {"p1": {"a/" + CARD_ID + ".md": card(), "b/" + CARD_ID + ".md": card(product="X9"),
                        "a.txt": support.RAW_A}}
        result = self.place({"run": "r", "kind": "import", "path": "import", "picks": ["p1"]}, picks=picks)
        self.assertEqual(len(result["accepted"]), 1)
        self.assertEqual(result["rejected"][0]["reasons"][0]["code"], "card-id-duplicate")

    def test_markdown_raw_files_are_not_cards(self):
        self.assertFalse(looks_like_card(b"# Notes\n\nformat: plain\n"))
        self.assertFalse(looks_like_card(b"---\ntitle: x\n---\nformat: y\n"))
        self.assertTrue(looks_like_card(card().encode("utf-8")))
        markdown_raw = b"# Synthetic notes\n\nCalibration interval: 18 months.\n"
        sha = hashlib.sha256(markdown_raw).hexdigest()
        result = self.import_cards({"c.md": card(card_id="c", sha=sha)}, {"notes.md": markdown_raw})
        self.assertTrue(result["committed"], result)
        self.assertEqual(result["raw"]["stored"][0]["name"], "notes.md")

    def test_renditions_are_placed_outside_git(self):
        handle = self.tmp / "conv"
        (handle / "text").mkdir(parents=True)
        (handle / "text" / (support.SHA_A + ".txt")).write_text("rendition", encoding="utf-8")
        picks = {"p1": {CARD_ID + ".md": card(), "a.txt": support.RAW_A}}
        result = self.place({"run": "r", "kind": "import", "path": "import", "picks": ["p1"],
                             "conversions": ["c1"]}, picks=picks, outputs={"c1": handle})
        self.assertTrue(result["committed"])
        self.assertEqual((self.core.repo / ".index" / "text" / (support.SHA_A + ".txt")).read_text(encoding="utf-8"),
                         "rendition")
        self.assertNotIn(".index/text/" + support.SHA_A + ".txt", self.core.tracked())

    def test_repo_changed_and_dirty_are_reported(self):
        result = self.place({"run": "r", "kind": "import", "path": "import", "picks": ["p1"], "head": "0" * 40},
                            picks={"p1": {CARD_ID + ".md": card(), "a.txt": support.RAW_A}})
        self.assertFalse(result["committed"])
        self.assertEqual(result["error"], "repo-changed")
        with open(self.core.repo / ".gitignore", "a", encoding="utf-8") as handle:
            handle.write("edited-by-hand/\n")
        result = self.import_cards({CARD_ID + ".md": card()}, {"a.txt": support.RAW_A})
        self.assertEqual(result["error"], "repo-dirty")

    def test_path_one_records_skill_raw_and_origin(self):
        produced = self.tmp / "produced"
        produced.mkdir()
        (produced / (CARD_ID + ".md")).write_text(card(), encoding="utf-8")
        result = self.place({"run": "r", "kind": "import", "path": "skill", "picks": ["raw"], "cards": ["h1"]},
                            picks={"raw": {"a.txt": support.RAW_A, "b.txt": support.RAW_B}},
                            outputs={"h1": produced})
        self.assertTrue(result["committed"], result)
        kb = json.loads((self.core.repo / "kb.json").read_text(encoding="utf-8"))
        self.assertEqual(kb["skillRaw"], [support.SHA_A])  # b.txt produced no accepted card, so it is not stored
        header, _, _ = parse_document((self.core.repo / "cards" / (CARD_ID + ".md")).read_bytes())
        self.assertEqual(header["origin"], "skill")
        self.assertEqual(kind_of(self.core.head_message()), "import")


@unittest.skipUnless(support.git_available(), "Git is needed for the fake repository")
class UndoTests(PlaceTests.__base__):
    def setUp(self):
        super().setUp()
        self.core = FakeCore(self.tmp)
        job = self.core.job(stage=(), picks={"skill": {"SKILL.md": SKILL}})
        init(job, self.core.host(), {"run": "init-1", "skill": "skill", "id": "example-kb", "title": "T",
                                     "head": None})

    def do_import(self, card_id, raw, run):
        job = self.core.job(picks={"p": {card_id + ".md": card(card_id=card_id, sha=hashlib.sha256(raw).hexdigest()),
                                         card_id + ".txt": raw}})
        return place(job, self.core.host(), {"run": run, "kind": "import", "path": "import", "picks": ["p"],
                                             "head": self.core.head()})

    def test_undo_latest_import_once(self):
        self.do_import("a", support.RAW_A, "r1")
        self.do_import("b", support.RAW_B, "r2")
        self.assertTrue(can_undo(self.core.head_message()))
        self.core.revert(self.core.head())
        self.assertFalse((self.core.repo / "cards" / "b.md").exists())
        self.assertTrue((self.core.repo / "cards" / "a.md").exists())
        self.assertEqual(kind_of(self.core.head_message()), "undo")
        # Only once: the import before it cannot be undone now.
        self.assertFalse(can_undo(self.core.head_message()))
        with self.assertRaises(HostError):
            self.core.revert(self.core.head())
        # The state comes from Git alone: a new FakeCore view of the same repository agrees.
        self.assertFalse(can_undo(self.core.git("log", "-1", "--format=%B").stdout))

    def test_no_undo_after_skill_change(self):
        self.do_import("a", support.RAW_A, "r1")
        job = self.core.job(picks={"s": {"SKILL.md": SKILL.replace("example-instrument-specs", "renamed-skill")}})
        result = place(job, self.core.host(), {"run": "s1", "kind": "skill", "skill": "s", "head": self.core.head()})
        self.assertTrue(result["committed"], result)
        self.assertEqual(kind_of(self.core.head_message()), "skill")
        self.assertFalse(can_undo(self.core.head_message()))
        with self.assertRaises(HostError):
            self.core.revert(self.core.head())

    def test_no_undo_after_pull(self):
        self.do_import("a", support.RAW_A, "r1")
        self.core.git("commit", "-q", "--allow-empty", "-m", "Pull\n\nRun: p1\nKind: pull")
        self.assertFalse(can_undo(self.core.head_message()))

    def test_undo_after_init_is_not_offered(self):
        self.assertFalse(can_undo(self.core.head_message()))


@unittest.skipUnless(support.git_available(), "Git is needed for the fake repository")
class SkillRedoTests(PlaceTests.__base__):
    """更換 Skill: redo Skill-made cards as one run and one commit; imported cards per owner C1."""

    def setUp(self):
        super().setUp()
        self.core = FakeCore(self.tmp)
        job = self.core.job(stage=(), picks={"skill": {"SKILL.md": SKILL}})
        init(job, self.core.host(), {"run": "init-1", "skill": "skill", "id": "example-kb", "title": "T",
                                     "head": None})
        # Two Skill-made cards (path ①) and two imported cards (path ②).
        produced = self.tmp / "produced"
        produced.mkdir()
        (produced / "skill-a.md").write_text(card(card_id="skill-a"), encoding="utf-8")
        (produced / "skill-b.md").write_text(card(card_id="skill-b"), encoding="utf-8")
        job = self.core.job(picks={"raw": {"a.txt": support.RAW_A}}, outputs={"h": produced})
        result = place(job, self.core.host(), {"run": "r1", "kind": "import", "path": "skill", "picks": ["raw"],
                                               "cards": ["h"], "head": self.core.head()})
        self.assertTrue(result["committed"], result)
        job = self.core.job(picks={"p": {"import-ok.md": card(card_id="import-ok", topic="safety"),
                                         "import-bad.md": card(card_id="import-bad", topic="calibration"),
                                         "b.txt": support.RAW_B}})
        imported = place(job, self.core.host(), {"run": "r2", "kind": "import", "path": "import", "picks": ["p"],
                                                 "head": self.core.head()})
        self.assertEqual(len(imported["accepted"]), 2, imported)

    def redo(self, regenerated):
        new_skill = SKILL.replace("values: [calibration, interface, safety, specifications]",
                                  "values: [interface, safety, specifications, maintenance]")
        new_skill = new_skill.replace("example-instrument-specs", "example-specs-v2")
        produced = self.tmp / "regenerated"
        produced.mkdir()
        for card_id, text in regenerated.items():
            (produced / (card_id + ".md")).write_text(text, encoding="utf-8")
        job = self.core.job(picks={"s": {"SKILL.md": new_skill}}, outputs={"h": produced})
        return place(job, self.core.host(), {"run": "redo-1", "kind": "skill", "skill": "s", "cards": ["h"],
                                             "head": self.core.head()})

    def test_redo_replaces_skill_cards_and_checks_imported_cards(self):
        commits_before = len(self.core.log())
        result = self.redo({"skill-a": card(card_id="skill-a", topic="maintenance"),
                            "skill-c": card(card_id="skill-c", topic="interface")})
        self.assertTrue(result["committed"], result)
        self.assertEqual(len(self.core.log()), commits_before + 1)  # one run, one commit
        self.assertEqual(kind_of(self.core.head_message()), "skill")
        self.assertIn("Change Skill to example-specs-v2", self.core.head_message())
        cards = sorted(p.name for p in (self.core.repo / "cards").iterdir())
        self.assertEqual(cards, ["import-ok.md", "skill-a.md", "skill-c.md"])
        removed = {entry["id"]: entry for entry in result["removed"]}
        self.assertEqual(set(removed), {"import-bad", "skill-b"})
        self.assertEqual(removed["import-bad"]["origin"], "import")
        self.assertIn("card-tag-closed", [r["code"] for r in removed["import-bad"]["reasons"]])
        self.assertEqual(removed["skill-b"]["origin"], "skill")
        # The title comes from the card's header, so the page can name what was removed.
        self.assertTrue(removed["import-bad"]["title"])
        self.assertNotEqual(removed["import-bad"]["title"], "import-bad")
        self.assertEqual(result["kept"], ["import-ok"])
        self.assertIn("- import-bad", self.core.head_message())
        self.assertIn("example-specs-v2", (self.core.repo / "skill" / "SKILL.md").read_text(encoding="utf-8"))
        kb = json.loads((self.core.repo / "kb.json").read_text(encoding="utf-8"))
        self.assertEqual(kb["skillRaw"], [support.SHA_A])
        self.assertFalse(can_undo(self.core.head_message()))

    def test_regenerated_card_cannot_take_a_kept_imported_id(self):
        result = self.redo({"import-ok": card(card_id="import-ok", topic="interface")})
        self.assertEqual(result["rejected"][0]["reasons"][0]["code"], "card-id-imported")
        header, _, _ = parse_document((self.core.repo / "cards" / "import-ok.md").read_bytes())
        self.assertEqual(header["origin"], "import")

    def test_regenerated_cards_are_checked(self):
        result = self.redo({"skill-a": card(card_id="skill-a", topic="calibration")})
        self.assertEqual(result["rejected"][0]["reasons"][0]["code"], "card-tag-closed")
        self.assertFalse((self.core.repo / "cards" / "skill-a.md").exists())

    def test_failed_redo_changes_nothing(self):
        head = self.core.head()
        (self.core.repo / "cards" / "skill-a.md").write_text("edited by hand", encoding="utf-8")
        result = self.redo({"skill-a": card(card_id="skill-a", topic="maintenance")})
        self.assertEqual(result["error"], "repo-dirty")
        self.assertEqual(self.core.head(), head)
        self.core.git("checkout", "--", "cards/skill-a.md")
        self.assertIn("example-instrument-specs", (self.core.repo / "skill" / "SKILL.md").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
