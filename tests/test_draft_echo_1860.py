"""Only an exact repeat edit may identify itself to the writer's live feed."""
from __future__ import annotations

from contextlib import closing
import http.client
import json
import threading
from unittest.mock import patch

from aim_next.server import create_server
from reader_fixture import ReaderCase


class DraftEcho(ReaderCase):
    def setUp(self):
        super().setUp()
        self.server = create_server(lambda: self.store, "test-instance", "owner", self.path.parent, token="fixture")
        thread = threading.Thread(target=self.server.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def save(self, revision, body, source=None, draft="trail"):
        return self.envelope("draft.save", {"draft_id": draft},
                             dict(source_ref=source or self.opening, topic_id="t1", body=body,
                                  generation="gA", attachments=[], quotes=[], addressees=[]),
                             {"draft_revision": revision})

    def request(self, envelope, echo="1"):
        headers = {"Authorization": "Bearer fixture", "Origin": self.server.origin, "Content-Type": "application/json"}
        if echo is not None:
            headers["X-AIM-Draft-Echo"] = echo
        with closing(http.client.HTTPConnection(*self.server.server_address, timeout=4)) as connection:
            connection.request("POST", "/api/command", json.dumps(envelope), headers)
            response = connection.getresponse()
            self.assertEqual(response.status, 200)
            return json.load(response)

    def test_echo_names_the_commit_only_in_its_original_response(self):
        first = self.request(self.save(0, "North"))
        self.committed(first)
        self.assertNotIn("reply_commit_seq", first)
        for revision in (1, 2):
            envelope = self.save(revision, "North" + "!" * revision)
            answer = self.request(envelope)
            self.assertEqual(self.committed(answer)["draft_revision"], revision + 1)
            self.assertEqual(answer.pop("reply_commit_seq"), self.store.view("owner", "health_light", {})["commit_seq"])
            self.assertEqual(self.request(envelope), answer)
            self.assertEqual(self.store.view("owner", "operation", {"operation_id": envelope["operation_id"]}), answer)

    def test_old_clients_empty_writing_joins_stale_revisions_and_topic_composers_refresh(self):
        self.committed(self.save_draft("trail", self.opening, "t1", "North"))
        for envelope, opt in [(self.save(1, "Legacy"), None), (self.save(2, "Unknown"), "2"),
                              (self.save(3, "  "), "1"), (self.save(4, "New"), "1"),
                              (self.save(0, "Joined", draft="other"), "1"), (self.save(4, "Lagged"), "1"),
                              (self.save(0, "Topic", {"kind": "topic", "id": "t1"}, "topic"), "1"),
                              (self.save(1, "Topic again", {"kind": "topic", "id": "t1"}, "topic"), "1")]:
            answer = self.request(envelope, opt)
            self.committed(answer)
            self.assertNotIn("reply_commit_seq", answer)
        rejected = self.request(self.save(1, "Refused", draft="unknown"))
        self.rejected(rejected, "REVISION_CONFLICT")
        self.assertNotIn("reply_commit_seq", rejected)

    def test_another_change_in_the_transaction_forces_a_full_refresh(self):
        self.committed(self.save_draft("trail", self.opening, "t1", "Original"))
        real = self.store._health_commit

        def with_notice(db, *args, **kwargs):
            self.store._change(db, "topic", "t1", "topic", "t1", 2)
            return real(db, *args, **kwargs)

        with patch.object(self.store, "_health_commit", with_notice):
            answer = self.request(self.save(1, "Longer"))
        self.committed(answer)
        self.assertNotIn("reply_commit_seq", answer)
