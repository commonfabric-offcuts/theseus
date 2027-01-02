from __future__ import annotations

"""Message positions are scoped to the same reader, topic and snapshot as the cards."""
from unittest.mock import patch

from aim_next.contract import LIMITS, _json
from test_pipeline_steering import PipelineCase


class LinkedOpening(PipelineCase):
    def linked_opening(self, message, actor="owner", topic="t1"):
        return self.store.view(actor, "topic_opening", {"topic_id": topic, "message_id": message})

    def test_exact_position_without_copying_words_even_outside_the_first_page(self):
        root = self.post("First")
        reply = self.post("An older reply", actor="owner", reply_to=root)
        for index in range(10):
            self.post("Newer %d" % index)
        for mid in (root, reply):
            source = self.store.view("owner", "source", {"source_ref": {"kind": "message", "id": mid}})
            with patch.object(self.store, "_message_access", wraps=self.store._message_access) as access, \
                    patch.object(self.store, "_view_topic", wraps=self.store._view_topic) as header:
                opening = self.linked_opening(mid)
                self.assertNotIn("error", opening)
                self.assertIs(access.call_args_list[0].args[0], header.call_args.args[0])
            self.assertEqual(opening["landing"], {
                "instance_id": source["instance_id"], "topic_id": source["topic_id"],
                "source_ref": source["source_ref"], "seq": source["seq"], "dossier": {"root_id": root},
            })
            self.assertEqual(source["dossier"]["root_id"], root)
            self.assertNotIn(mid, [row["id"] for row in opening["feed"]["items"]])
        self.assertNotIn("landing", self.store.view("owner", "topic_opening", {"topic_id": "t1"}))

    def test_message_and_topic_access_are_both_required(self):
        self.participation("other-reader", True)
        private = self.post("Private", actor="owner", whisper=True, addressees=["agent-a"])
        self.assertEqual(self.linked_opening(private, "agent-a")["landing"]["source_ref"]["id"], private)
        for mid, actor in ((private, "other-reader"), (self.post("Public"), "outsider"), ("missing", "owner")):
            denied = self.linked_opening(mid, actor)
            self.assertEqual(denied["error"]["code"], "FORBIDDEN")
            self.assertFalse({"feed", "header", "landing"} & denied.keys())
        self.participation("other-reader", False)
        self.assertEqual(self.linked_opening(self.post("Public again"), "other-reader")["error"]["code"], "FORBIDDEN")

    def test_wrong_topic_or_malformed_address_cannot_supply_a_landing(self):
        mid = self.post("A different topic")
        for message, topic in ((mid, "other"), (None, "t1"), ("", "t1"), ([], "t1")):
            answer = self.linked_opening(message, topic=topic)
            self.assertEqual(answer["error"]["code"], "INVALID_ARGUMENT")
            self.assertNotIn("landing", answer)

    def test_the_position_counts_toward_the_response_limit(self):
        mid = self.post("Budget")
        self.committed(self.save_draft("draft", {"kind": "topic", "id": "t1"}, "t1", "Écrire " * 12000))
        full = self.linked_opening(mid)
        full["feed"].pop("done_recent", None)
        size = len(_json(full).encode())
        with patch.dict(LIMITS, summary_utf8_bytes=size - 1):
            trimmed = self.linked_opening(mid)
            self.assertEqual(trimmed["landing"], full["landing"])
            self.assertLess(len(_json(trimmed).encode()), size)
        with patch.dict(LIMITS, summary_utf8_bytes=100):
            self.assertEqual(self.linked_opening(mid)["error"]["code"], "VIEW_TOO_LARGE")

    def test_delivery_alone_never_grants_the_opening(self):
        self.participation("outsider", True)
        mid = self.post("A delivery", actor="owner", addressees=["outsider"], intent="tell")
        self.participation("outsider", False)
        source = self.source({"kind": "message", "id": mid}, actor="outsider")
        self.assertEqual(source["body"], "A delivery")
        denied = self.linked_opening(mid, "outsider")
        self.assertEqual(denied["error"]["code"], "FORBIDDEN")
        self.assertFalse({"feed", "header", "landing"} & denied.keys())
