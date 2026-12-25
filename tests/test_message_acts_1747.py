"""Bounded refresh of the messages already loaded by a topic reader."""
from unittest.mock import patch

from aim_next import stacks
from aim_next.contract import LIMITS
import test_stacks as fixtures


class NamedActReads(fixtures.StackCase):
    def read(self, actor="owner", **options):
        return self.store.view(actor, "message_acts", {"topic_id": "t1", **options})

    def test_one_lookup_includes_empty_replies_and_omits_another_readers_star(self):
        head = self.opening["id"]
        plain = self.post(reply_to=head)
        starred = self.post(reply_to=head)
        self.committed(self.star(starred))
        self.committed(self.star(plain, actor="agent-a"))
        self.committed(self.star(head))
        page = self.read()
        with patch.object(stacks, "current_acts", wraps=stacks.current_acts) as lookup:
            batch = self.read(message_ids=[starred, plain, "unknown"])
        lookup.assert_called_once()
        self.assertEqual(lookup.call_args.args[1:], ("owner", [starred, plain]))
        self.assertEqual(lookup.call_args.kwargs, {"page_lookup": True})
        self.assertEqual(batch, {
            "instance_id": "test-instance", "topic_id": "t1", "version": page["version"],
            "items": [next(row for row in page["items"] if row["message_id"] == starred),
                      {"message_id": plain, "seq": self.sql("SELECT seq FROM messages WHERE id=?", (plain,))[0][0],
                       "acts": stacks.EMPTY}]})

    def test_hidden_unknown_and_other_topic_ids_are_omitted_without_disclosing_acts(self):
        here = self.opening["id"]
        secret = self.post("Between us", actor="owner", addressees=["agent-a"], whisper=True)
        self.committed(self.star(secret, actor="owner"))
        source = {"kind": "new_topic", "id": "opening-two", "workspace_id": "w1"}
        self.committed(self.save_draft("second", source, "t2", "Elsewhere",
                                       opening={"workspace_id": "w1", "title": "Elsewhere", "participants": ["agent-a"]}))
        self.committed(self.prepare("second", "t2", submission="opening-two", send_op="open-two"))
        there = self.committed(self.command("topic.create_and_send", {"submission_id": "opening-two"},
                                             target={"topic_id": "t2"}, op="open-two"))["message_id"]
        excluded = [secret, "unknown", there]
        self.assertEqual(self.read("agent-b", message_ids=excluded)["items"], [])
        self.assertEqual(self.read("agent-b", message_ids=excluded + [here]), self.read("agent-b", message_ids=[here]))
        self.assertEqual([r["message_id"] for r in self.read(message_ids=excluded)["items"]], [secret])
        self.rejected(self.read("other-reader", message_ids=[here]), "FORBIDDEN")

    def test_personal_tags_and_last_removal_match_pages(self):
        root = self.opening["id"]
        for revision, applied in enumerate((True, False)):
            self.committed(self.command("stack.tag", {"name": "Shore", "applied": applied},
                                        {"message_id": root}, {"tag_revision": revision}))
            page, batch = self.read(), self.read(message_ids=[root])
            self.assertEqual(batch["version"], page["version"])
            row, = batch["items"]
            self.assertEqual(row, next(item for item in page["items"] if item["message_id"] == root))
            self.assertEqual([tag["name"] for tag in row["acts"]["tags"]], ["Shore"] if applied else [])
            self.assertNotIn("tags", self.read("agent-a", message_ids=[root])["items"][0]["acts"])

    def test_one_hundred_ids_allowed_and_all_other_modes_exclusive(self):
        ids = [self.opening["id"]] + ["unknown-%d" % n for n in range(99)]
        self.assertEqual(self.read(message_ids=ids), self.read(message_ids=ids[:1]))
        self.assertEqual(len(self.read(message_ids=ids)["items"]), 1)
        for bad in (None, ids[0], {}, [], ids + ["one-more"], [ids[0], ids[0]], [""], [None],
                    [True], [0], [[]], [{}], ["m\n"], ["x" * 201]):
            with self.subTest(ids=bad):
                self.rejected(self.read(message_ids=bad), "INVALID_ARGUMENT")
        for option, value in (("cursor", 1), ("limit", 1), ("versions", [1])):
            for forbidden in (value, None):
                with self.subTest(option=option, value=forbidden):
                    self.rejected(self.read(message_ids=ids[:1], **{option: forbidden}), "INVALID_ARGUMENT")

    def test_oversized_answer_never_silently_drops_visible_ids(self):
        ids = [self.opening["id"], self.post()]
        with patch.dict(LIMITS, summary_utf8_bytes=256):
            self.rejected(self.read(message_ids=ids), "VIEW_TOO_LARGE")
