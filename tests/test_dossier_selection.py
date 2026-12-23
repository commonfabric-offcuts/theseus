from __future__ import annotations

from test_stacks import StackCase


class DossierSelectionTest(StackCase):
    def selection(self, ids, actor="owner", **args):
        return self.store.view(actor, "dossier_selection", dict(args, topic_id="t1", message_ids=ids))

    def read_selection(self, ids, **args):
        result = self.selection(ids, **args)
        self.assertNotIn("error", result, result)
        return result

    def tag(self, root, name, applied=True, revision=0, actor="owner"):
        return self.committed(self.command("stack.tag", {"name": name, "applied": applied},
                                           {"message_id": root}, {"tag_revision": revision}, actor=actor))

    def seq(self, message):
        return self.sql("SELECT seq FROM messages WHERE id=?", (message,))[0][0]

    def test_selection_reads_grouped_stars_revisions_and_tag_summary_in_one_snapshot(self):
        first, second, joined, elsewhere = [self.post() for _ in range(4)]
        reply = self.post(reply_to=joined)
        self.committed(self.join(joined, first))
        self.committed(self.fold(first))
        self.committed(self.star(reply))
        for root in (first, second):
            self.tag(root, "On both")
        self.tag(first, "On one")
        self.tag(elsewhere, "Outside")
        self.tag(second, "Retained")
        self.tag(second, "Retained", False, 1)
        for number in range(18):
            self.tag(first, "Full %02d" % number)
        self.committed(self.command("stack.aside", {"through": self.seq(second)}, {"message_id": second},
                                    {"aside_revision": 0}))
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": elsewhere}, {"trash_revision": 0}))
        before = self.sql("SELECT value FROM metadata WHERE key='commit_seq'")
        result = self.read_selection([second, first], tag_name="   RETAINED ")
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='commit_seq'"), before)
        self.assertEqual(result["unavailable"], [])
        self.assertEqual(result["requested_tag"], {"key": "retained", "name": "Retained"})
        # Each agent root starts with the fixture divergence reason as its first cover.
        self.assertEqual(result["items"], [
            {"message_id": second, "through": self.seq(second), "starred": False, "stars": {},
             "cover_revision": 1, "cover_refresh_pending": False, "cover_refresh_eligible": True,
             "star_revision": 0, "fold_revision": 0, "aside_revision": 1, "trash_revision": 0, "tag_revision": 2},
            {"message_id": first, "through": self.seq(reply), "starred": True, "stars": {reply: 1},
             "cover_revision": 1, "cover_refresh_pending": False, "cover_refresh_eligible": True,
             "star_revision": 0, "fold_revision": 1, "aside_revision": 0, "trash_revision": 0, "tag_revision": 0},
        ])
        tags = {row["name"]: (row["state"], row["applied_count"]) for row in result["tags"]}
        self.assertEqual({key: tags[key] for key in ("On both", "On one", "Outside")},
                         {"On both": ("all", 2), "On one": ("some", 1), "Outside": ("none", 0)})
        self.assertEqual(result["at_tag_limit"], 1)

    def test_unavailable_ids_are_indistinguishable_and_do_not_count_in_tags(self):
        self.participation("other-reader", True)
        valid, joined = self.post(), self.post()
        hidden = self.post(actor="other-reader", addressees=["agent-b"], whisper=True)
        unsent = self.post(actor="owner")
        self.committed(self.command("message.unsend", {}, {"message_id": unsent}))
        self.committed(self.join(joined, valid))
        source = {"kind": "new_topic", "id": "opening-two", "workspace_id": "w1"}
        self.committed(self.save_draft("draft-two", source, "t2", "Another topic",
                                       opening={"workspace_id": "w1", "title": "Another topic"}))
        self.committed(self.prepare("draft-two", "t2", submission="opening-two", send_op="open-two"))
        elsewhere = self.committed(self.command("topic.create_and_send", {"submission_id": "opening-two"},
                                                {"topic_id": "t2"}, op="open-two"))["message_id"]
        self.tag(valid, "Work")
        self.tag(valid, "Another reader's tag", actor="other-reader")
        missing = [hidden, "m-never-existed", elsewhere, unsent, joined]
        result = self.read_selection([missing[0], valid] + missing[1:], tag_name="Work")
        self.assertEqual(result["unavailable"], missing)
        self.assertEqual([row["message_id"] for row in result["items"]], [valid])
        self.assertEqual(result["tags"], [{"key": "work", "name": "Work", "state": "all", "applied_count": 1}])
        self.assertEqual(result["items"][0]["tag_revision"], 1)
        self.assertEqual(result["at_tag_limit"], 0)
        empty = self.read_selection(missing)
        self.assertEqual((empty["items"], empty["unavailable"]), ([], missing))
        self.assertEqual(empty["tags"][0]["state"], "none")
        forbidden = self.selection([valid], actor="outsider")
        self.assertEqual(forbidden["error"]["code"], "FORBIDDEN")

    def batch(self, act, read, revision, **options):
        targets = []
        for item in read["items"]:
            target = {"message_id": item["message_id"], "revision": item[revision]}
            if act == "message.star":
                target["stars"] = item["stars"]
                if options["starred"]:
                    target["fold_revision"] = item["fold_revision"]
            if act in ("stack.aside", "stack.trash"):
                target["through"] = item["through"]
            targets.append(target)
        return self.committed(self.command("stack.batch", dict(options, act=act, targets=targets), {"topic_id": "t1"}))

    def test_read_preconditions_can_be_sent_to_all_batch_actions(self):
        first, second = self.post(), self.post()
        reply = self.post(reply_to=second)
        self.committed(self.fold(first))
        self.tag(second, "Work")
        self.tag(second, "Work", False, 1)
        ids = [first, second]
        read = self.read_selection(ids, tag_name="WORK")
        self.assertEqual(self.batch("stack.tag", read, "tag_revision", name="WORK", applied=True)["changes"][1]
                         ["acts"][0]["after_revision"], 3)
        self.assertEqual(len(self.batch("message.star", read, "star_revision", starred=True)["changes"]), 2)
        self.assertEqual(len(self.batch("stack.aside", read, "aside_revision")["changes"]), 2)
        self.assertEqual(len(self.batch("stack.trash", read, "trash_revision", trashed=True)["changes"]), 2)
        after = self.read_selection(ids)
        self.assertEqual([item["trash_revision"] for item in after["items"]], [1, 1])
        self.assertEqual(after["items"][1]["through"], self.seq(reply))
        self.assertEqual(len(self.batch("message.star", after, "star_revision", starred=False)["changes"]), 2)

    def test_selection_cap_duplicates_and_tag_access(self):
        ids = [self.post() for _ in range(101)]
        result = self.read_selection(ids[:100])
        self.assertEqual([item["message_id"] for item in result["items"]], ids[:100])
        for invalid in (ids, [], [ids[0]] * 2, [42]):
            self.assertEqual(self.selection(invalid)["error"]["code"], "INVALID_ARGUMENT")
        self.tag(ids[0], "Personal")
        agent = self.read_selection(ids[:1], actor="agent-a")
        self.assertEqual((agent["tags"], agent["at_tag_limit"]), ([], 0))
        self.assertEqual(self.selection(ids[:1], actor="agent-a", tag_name="Personal")["error"]["code"], "FORBIDDEN")
