from __future__ import annotations

from unittest.mock import patch

from aim_next.contract import LIMITS
from reader_fixture import ReaderCase
import test_media as media
import test_topic_images as images


class SharedAttachmentsCase(ReaderCase):
    read_all = media.MediaCase.read_all
    ready = images.TopicImagesCase.ready
    post = images.TopicImagesCase.post

    def setUp(self):
        super().setUp()
        self.participation("other-reader", True)
        self.ready("picture", "one.png", actor="other-reader")
        self.ready("file", "notes.txt", actor="other-reader", content_type="text/plain", data=b"notes")
        self.refs = [{"id": "picture"}, {"id": "file"}]
        self.original = self.post("Original", actor="other-reader", attachments=self.refs)
        self.open_topic("t2")

    def open_topic(self, topic, workspace="w1", refs=None):
        target = {"opening_id": "open-" + topic}
        self.committed(self.command("opening.save", {
            "workspace_id": workspace, "topic_id": topic, "title": "Another topic",
            "participants": [], "body": "Opening", "attachments": refs or [],
        }, target, {"opening_revision": 0}))
        return self.committed(self.command("opening.publish", target=target,
                                           expected={"opening_revision": 1}))["message_id"]

    def share(self, topic="t2", actor="owner", refs=None, **extra):
        return self.command("message.post", dict(body="Sharing", attachments=refs or self.refs, **extra),
                            {"topic_id": topic}, actor=actor)

    def assert_carrier(self, mid, topic="t2"):
        source = {"kind": "message", "id": mid}
        self.assertEqual(self.source(source, "agent-b")["attachments"],
                         self.source({"kind": "message", "id": self.original})["attachments"])
        self.assertEqual(self.sql("SELECT media_id FROM message_file_carriers WHERE message_id=? AND topic_id=? "
                                  "ORDER BY media_id", (mid, topic)), [("file",), ("picture",)])
        self.assertEqual(self.sql("SELECT media_id FROM attachment_sources WHERE source_kind='message' "
                                  "AND source_id=? ORDER BY media_id", (mid,)), [("file",), ("picture",)])
        with self.store.open_media("agent-b", {"media_id": "file", "source_ref": source}) as resource:
            self.assertEqual(self.read_all(resource), b"notes")

    def test_one_member_can_reshare_another_members_file_twice(self):
        self.ready("report", "report.txt", actor="agent-a", content_type="text/plain", data=b"report")
        refs = [{"id": "report"}]
        self.post("Report", actor="agent-a", attachments=refs)
        for _ in range(2):
            self.committed(self.share(actor="agent-b", refs=refs))
        self.assertEqual(self.sql("SELECT count(*) FROM message_file_carriers WHERE media_id='report'"), [(3,)])

    def test_post_reply_and_second_carrier_survive_loss_of_first(self):
        first = self.committed(self.share())["message_id"]
        self.assert_carrier(first)
        self.committed(self.command("message.retract", target={"message_id": self.original}, actor="other-reader"))
        reply = self.committed(self.share(reply_to=first))["message_id"]
        self.assertEqual(self.source({"kind": "message", "id": reply})["attachments"],
                         self.source({"kind": "message", "id": first})["attachments"])
        self.assertEqual(self.sql("SELECT id,actor_id FROM media_intents ORDER BY id"),
                         [("file", "other-reader"), ("picture", "other-reader")])

    def save(self, **extra):
        return self.command("draft.save", dict(source_ref={"kind": "topic", "id": "t2"}, topic_id="t2",
                                               generation="gA", body="Sharing", attachments=self.refs, **extra),
                            {"draft_id": "compose"}, {"draft_revision": 0})

    def test_save_prepare_and_publish(self):
        self.committed(self.save())
        self.committed(self.prepare("compose", "t2"))
        sent = self.committed(self.command("message.send", {"submission_id": "s1"},
                                           {"topic_id": "t2"}, op="send-1"))
        self.assert_carrier(sent["message_id"])

    def test_recheck_visibility_at_prepare_and_send(self):
        self.committed(self.save())
        target = {"message_id": self.original}
        self.committed(self.command("message.edit_open", {"holder": "writer"}, target, actor="other-reader"))
        self.rejected(self.prepare("compose", "t2"), "FORBIDDEN")
        self.committed(self.command("message.edit_close", {"holder": "writer"}, target, actor="other-reader"))
        self.committed(self.prepare("compose", "t2"))
        self.committed(self.command("message.retract", target={"message_id": self.original}, actor="other-reader"))
        self.rejected(self.command("message.send", {"submission_id": "s1"}, {"topic_id": "t2"}, op="send-1"),
                      "FORBIDDEN")

    def test_opening_and_new_topic_submission(self):
        self.assert_carrier(self.open_topic("t3", refs=self.refs), "t3")
        self.committed(self.command("draft.save", {
            "source_ref": {"kind": "new_topic", "id": "new", "workspace_id": "w1"},
            "opening": {"workspace_id": "w1", "title": "Draft opening", "participants": []},
            "topic_id": "t4", "generation": "gA", "body": "Opening", "attachments": self.refs,
        }, {"draft_id": "new"}, {"draft_revision": 0}))
        self.committed(self.prepare("new", "t4"))
        sent = self.committed(self.command("topic.create_and_send", {"submission_id": "s1"},
                                           {"topic_id": "t4"}, op="send-1"))
        self.assert_carrier(sent["message_id"], "t4")

    def test_pencil_uses_selected_destination_even_when_draft_is_elsewhere(self):
        self.other_outcome()
        destination = {"kind": "topic", "workspaceId": "w1", "topicId": "t2", "outcome": "First", "topic": "Two"}
        self.committed(self.command("draft.save", {
            "source_ref": {"kind": "topic", "id": "elsewhere"}, "topic_id": "elsewhere",
            "generation": "gA", "body": "Sharing", "attachments": self.refs, "pencil_destination": destination,
        }, {"draft_id": "compose"}, {"draft_revision": 0}))
        fence = {"open_destination": "topic", "pencil_draft": {"id": "compose", "generation": "gA", "revision": 1}}
        sent = self.committed(self.command("message.post", {"body": "Sharing", "attachments": self.refs},
                                           {"topic_id": "t2"}, fence))
        self.assert_carrier(sent["message_id"])

    def test_edit_still_appends_images_only(self):
        mid = self.committed(self.command("message.post", {"body": "Keep"}, {"topic_id": "t2"}))["message_id"]

        def edit(refs):
            return self.command("message.edit", {"body": "Keep", "attachments": refs},
                                {"message_id": mid}, {"message_revision": 1})
        self.rejected(edit(self.refs), "INVALID_ARGUMENT")
        self.committed(edit(self.refs[:1]))
        self.assertEqual(self.sql("SELECT topic_id,media_id FROM message_file_carriers WHERE message_id=?", (mid,)),
                         [("t2", "picture")])
        self.assertEqual(self.sql("SELECT media_id FROM attachment_sources WHERE source_id=?", (mid,)), [("picture",)])

    def other_outcome(self):
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Second", "purpose": "Separate",
                                                          "team": ["agent-a"], "coordinator": "agent-a"}))
        self.open_topic("elsewhere", "w2")

    def test_cross_outcome_and_incorrect_pencil_workspace(self):
        self.other_outcome()
        self.rejected(self.share("elsewhere"), "FORBIDDEN")
        self.rejected(self.command("draft.save", {
            "source_ref": {"kind": "new_topic", "id": "new", "workspace_id": "w1"},
            "opening": {"workspace_id": "w2", "title": "Different outcome", "participants": []},
            "topic_id": "t4", "generation": "gA", "body": "Opening", "attachments": self.refs,
        }, {"draft_id": "new"}, {"draft_revision": 0}), "FORBIDDEN")
        for workspace, topic in (("w2", "elsewhere"), ("w1", "elsewhere"), ("w2", "t2")):
            destination = {"kind": "topic", "workspaceId": workspace, "topicId": topic,
                           "outcome": "Second", "topic": "Elsewhere"}
            self.rejected(self.save(pencil_destination=destination), "FORBIDDEN")

    def test_topic_guest_and_whisper_outsider_cannot_share_unseen_files(self):
        self.committed(self.command("participation.set", {"actor_id": "outsider", "present": True},
                                    {"topic_id": "t2"}))
        self.rejected(self.share(actor="outsider"), "FORBIDDEN")
        self.ready("private", "one.png")
        refs = [{"id": "private"}]
        self.post("Private", attachments=refs, whisper=True, addressees=["agent-a"])
        self.rejected(self.share(actor="agent-b", refs=refs), "FORBIDDEN")

    def test_held_removed_withdrawn_and_stale_carriers(self):
        for verb in ("edit_open", "unsend", "retract", "withdraw"):
            with self.subTest(verb=verb):
                self.ready(verb, "one.png")
                refs = [{"id": verb}]
                extra = dict(intent="ask", addressees=["agent-a"]) if verb == "withdraw" else {}
                mid = self.post("Source", attachments=refs, **extra)
                args = {"holder": "editing"} if verb == "edit_open" else {}
                self.committed(self.command("message." + verb, args, {"message_id": mid}))
                self.rejected(self.share(actor="agent-b", refs=refs), "FORBIDDEN")
        self.ready("stale", "one.png")
        self.sql("INSERT INTO message_file_carriers VALUES ('stale','t1',?)", (self.original,))
        self.rejected(self.share(actor="agent-b", refs=[{"id": "stale"}]), "FORBIDDEN")

    def test_removal_metadata_limits_mail_and_notebook(self):
        self.rejected(self.share(refs=[{"id": "file", "name": "other"}]), "INVALID_ARGUMENT")
        for limit in ("attachment_bytes", "attachment_count"):
            with patch.dict(LIMITS, {limit: 1}):
                self.rejected(self.share(), "TOO_MANY_ATTACHMENTS")
        self.rejected(self.memory(actor="owner", attachments=self.refs), "FORBIDDEN")
        self.sql("INSERT INTO actors(id,kind,name) VALUES ('mail','agent','Mail')")
        self.participation("mail", True)
        self.rejected(self.share("t1", actor="mail", intent="tell", addressees=["owner"],
                                 mail_delivery={"admission_path": "forwarded", "approved_from": None}), "FORBIDDEN")
        self.sql("INSERT INTO attachment_removals VALUES ('file','owner',1234,'removed')")
        self.rejected(self.share(), "MEDIA_REMOVED")
        self.rejected(self.share("t1", actor="other-reader"), "MEDIA_REMOVED")
        self.other_outcome()
        self.rejected(self.share("elsewhere", refs=[{"id": "file"}]), "FORBIDDEN")
