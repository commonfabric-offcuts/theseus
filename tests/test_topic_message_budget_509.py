from __future__ import annotations

from collections import Counter
from copy import deepcopy
from unittest.mock import patch

from aim_next import conversation
from aim_next.contract import LIMITS, Refusal, _json
from aim_next.dossier_positions import FORMAT
from aim_next.file_tags import FILE_MARK_PREVIEW
from aim_next.message_edit import plain
from reader_fixture import ReaderCase
import test_dossier_covers
import test_file_marks_264
import test_stacks


def legacy_trim(answer, byte_limit, *, named, backwards, dossier, preview_ids):
    """Release 425's whole-envelope byte check on the same decorated read."""
    items = answer["items"]

    def oversized():
        return len(_json(plain(answer)).encode("utf-8")) > byte_limit

    marked_files = [item for item in items if item.get("file_tags")]
    if marked_files and oversized():
        for item in marked_files:
            marks = item["file_tags"]
            item["file_tag_counts"] = {media: len(tags) for media, tags in marks.items()}
            item["file_tags"] = {media: tags[:FILE_MARK_PREVIEW] for media, tags in marks.items()}
        for field in ("file_tags", "file_tag_counts"):
            if not oversized():
                break
            for item in marked_files:
                del item[field]
    while oversized():
        if named:
            raise Refusal("VIEW_TOO_LARGE", "The named messages cannot fit in one bounded response")
        if len(items) <= 1:
            raise Refusal("VIEW_TOO_LARGE", "A preview cannot fit in the bounded response")
        if preview_ids is not None:
            farthest = next(mid for mid in reversed(preview_ids) if any(row["id"] == mid for row in items))
            items[:] = [row for row in items if row["id"] != farthest]
        elif dossier is not None:
            items.pop(next(index for index, item in enumerate(items) if item["id"] != dossier))
            answer["next_cursor"] = next((item["seq"] for item in items if item["id"] != dossier), items[0]["seq"])
        else:
            items.pop(0 if backwards else -1)
            answer["next_cursor"] = items[0 if backwards else -1]["seq"]


class TopicMessageBudgetCase(ReaderCase):
    ready = test_file_marks_264.FileMarksCase.ready
    tag = test_file_marks_264.FileMarksCase.tag
    post = test_stacks.StackCase.post
    cover = test_dossier_covers.CoverCase.cover

    def setUp(self):
        super().setUp()
        self.ready("notes", "résumé.txt", content_type="text/plain", data=b"Fixture notes")
        self.roots = []
        self.members = []
        for dossier in range(3):
            root = self.file_post(f"Dossier {dossier}")
            self.roots.append(root)
            self.committed(self.cover(root, {"stands": "é" * 12800}, actor="owner"))
            self.members.append([root] + [self.file_post(f"Reply {reply}", reply_to=root) for reply in range(6)])
        for label in range(20):
            self.tag("notes", "📁" * 24 + f' "{label:02d}"')

    def file_post(self, words, **args):
        return self.post(words, actor="owner", attachments=[{"id": "notes"}], **args)

    def read(self, name, **args):
        return self.store.view("owner", name, dict(topic_id="t1", **args))

    def test_trim_directions_and_formats_keep_exact_release_425_bytes(self):
        last_reply, = self.sql("SELECT seq FROM messages WHERE id=?", (self.members[1][-1],))[0]
        views = (
            ("topic_messages", {}),
            ("topic_messages", {"direction": "before"}),
            ("topic_messages", {"dossier_id": self.roots[1]}),
            ("topic_messages", {"dossier_id": self.roots[1], "cursor": last_reply + 1}),
            ("topic_dossiers", {}),
            ("topic_opening", {}),
        )
        for name, args in views:
            formats = (None, FORMAT) if name == "topic_messages" else (None,)
            for wire in formats:
                request = dict(args, position_format=wire) if wire is not None else args
                trimmed = []

                def release_425(answer, limit, **scope):
                    size = len(answer["items"])
                    self.assertTrue(any(item.get("file_tags") for item in answer["items"]))
                    reserve = 4096 if scope["preview_ids"] is not None else 0
                    self.assertEqual(limit, LIMITS["summary_utf8_bytes"] - reserve)
                    legacy_trim(answer, limit, **scope)
                    trimmed.append(size - len(answer["items"]))

                with self.subTest(name=name, request=request):
                    with patch.object(conversation, "_trim_topic_messages", side_effect=release_425):
                        expected = self.read(name, **request)
                    actual = self.read(name, **request)
                    self.assertNotIn("error", expected, expected.get("error"))
                    self.assertEqual(_json(actual).encode("utf-8"), _json(expected).encode("utf-8"))
                    self.assertGreater(trimmed[0], 0)
                    page = actual["feed"] if name == "topic_opening" else actual
                    self.assertIsNotNone(page["next_cursor"])
                    self.assertTrue(any(item["attachments"] for item in page["items"]))
                    if wire is not None:
                        self.assertEqual(actual["position_format"], FORMAT)
                    self.assertLessEqual(len(_json(actual).encode("utf-8")), LIMITS["summary_utf8_bytes"])

    def test_file_mark_reduction_and_named_refusal_keep_exact_release_425_bytes(self):
        # This named reply repeats its root cover once. The marked attachment
        # can retain its full marks, its preview, only the count, or no marks.
        message = self.members[0][1]
        args = {"message_ids": [message]}
        bare_size = []

        def measure_bare(answer, limit, **scope):
            bare = plain(answer)
            row, = bare["items"]
            bare = dict(bare, items=[{key: value for key, value in row.items() if key != "file_tags"}])
            bare_size.append(len(_json(bare).encode("utf-8")))
            legacy_trim(answer, limit, **scope)

        with patch.object(conversation, "_trim_topic_messages", side_effect=measure_bare):
            self.assertNotIn("error", self.read("topic_messages", **args))

        modes = ((LIMITS["summary_utf8_bytes"], 20, {}), (30000, FILE_MARK_PREVIEW, {"notes": 20}),
                 (28200, 0, {"notes": 20}), (bare_size[0], 0, {}), (bare_size[0] - 1, 0, {}))
        for limit, marks, counts in modes:
            with self.subTest(limit=limit), patch.dict(LIMITS, summary_utf8_bytes=limit):
                with patch.object(conversation, "_trim_topic_messages", side_effect=legacy_trim):
                    expected = self.read("topic_messages", **args)
                actual = self.read("topic_messages", **args)
                self.assertEqual(_json(actual).encode("utf-8"), _json(expected).encode("utf-8"))
                if limit < bare_size[0]:
                    self.assertEqual(actual["error"]["code"], "VIEW_TOO_LARGE")
                else:
                    row, = actual["items"]
                    self.assertEqual(len(row.get("file_tags", {}).get("notes", [])), marks)
                    self.assertEqual(row.get("file_tag_counts", {}), counts)

    def test_final_measurement_serializes_each_decorated_item_once(self):
        final_items = Counter()
        whole_pages = []

        def count_size(value):
            if isinstance(value, dict):
                if value.get("items"):
                    whole_pages.append(len(value["items"]))
                if "stack_position" in value and "id" in value:
                    final_items[value["id"]] += 1
            return _json(value)

        with patch.object(conversation, "_json", side_effect=count_size):
            answer = self.read("topic_messages", direction="before")
        self.assertNotIn("error", answer, answer.get("error"))
        self.assertEqual(whole_pages, [])
        selected = [self.opening["id"]] + [mid for rows in self.members for mid in rows]
        self.assertEqual(final_items, Counter(selected))
        self.assertGreater(len(final_items), len(answer["items"]))

    def test_trim_remeasures_the_changed_cursor_at_the_exact_byte_boundary(self):
        items = [{"id": str(seq), "seq": seq, "body": 'é "\\'} for seq in (8, 9, 10)]
        reply = {"items": items, "next_cursor": 10}
        boundary = len(_json({"items": items[:2], "next_cursor": 9}).encode("utf-8"))
        for byte_limit, expected_items in ((boundary, items[:2]), (boundary - 1, items[:1])):
            with self.subTest(byte_limit=byte_limit):
                actual = deepcopy(reply)
                conversation._trim_topic_messages(actual, byte_limit, named=False, backwards=False,
                                                  dossier=None, preview_ids=None)
                self.assertEqual(actual["next_cursor"], expected_items[-1]["seq"])
                self.assertEqual(actual["items"], expected_items)
