from __future__ import annotations

import json
from unittest.mock import patch

from aim_next import store as store_module
from aim_next.topic_pins import _key
from reader_fixture import ReaderCase
import test_outcome_links_1021 as links
import test_topic_pins_1260 as originals
import test_wiki_page_pins_1546 as wiki


class LinkPinsCase(ReaderCase):
    pins = originals.TopicPinsCase.pins
    saved = links.OutcomeLinksCase.saved
    member = wiki.WikiPagePinsCase.member

    def link_pin(self, seq, pinned=True, *, actor="owner", topic="t1"):
        return self.command("topic_pin.set", {"kind": "link", "pinned": pinned},
                            {"topic_id": topic, "link_seq": seq}, actor=actor)

    def link(self, *args, **kwargs):
        return self.committed(self.saved(*args, **kwargs))["link"]["seq"]

    def traced(self, action, count):
        original, calls = store_module._connect, []

        def trace(*args, **kwargs):
            db, runtime = original(*args, **kwargs)
            db.set_trace_callback(calls.append)
            return db, runtime

        with patch.object(store_module, "_connect", trace):
            result = action()
        self.assertEqual(sum("FROM workspace_links" in sql for sql in calls), count)
        return result

    def test_private_idempotent_and_ordered_in_topic_and_conversation(self):
        self.member(True)
        first, second = self.link(), self.link("https://example.test/next")
        conversation = self.sql("SELECT id FROM topics WHERE workspace_id='w1' AND kind='conversation'")[0][0]
        before = self.public_state()
        for topic in ("t1", conversation):
            self.assertEqual(self.pins(topic=topic), [])
            for seq in (second, first):
                for changed in (True, False):
                    self.assertEqual(self.committed(self.link_pin(seq, topic=topic)),
                                     dict(topic_id=topic, link_seq=seq, kind="link", pinned=True, changed=changed))
            stored = json.loads(self.sql("SELECT value FROM metadata WHERE key=?", (_key("owner", topic),))[0][0])
            for pin, seq in zip(stored, (second, first)):
                self.assertEqual(pin, dict(kind="link", id=str(seq), pinned_ms=pin["pinned_ms"]))
                self.assertIs(type(pin["pinned_ms"]), int)
            self.assertEqual([p["link_seq"] for p in self.pins(topic=topic)], [second, first])
            self.assertEqual(self.pins("other-reader", topic), [])
            for changed in (True, False):
                self.assertIs(self.committed(self.link_pin(second, False, topic=topic))["changed"], changed)
            self.assertEqual([p["id"] for p in self.pins(topic=topic)], [str(first)])
        self.assertEqual(self.public_state(), before)

    def test_private_pin_cursor_tracks_alias_changes_without_exposing_link_ids(self):
        seq = self.link()
        self.committed(self.link_pin(seq))
        scope = {"kind": "actor", "id": "owner"}
        cursor = self.store.view("owner", "changes", {"scope": scope})["checkpoint"]
        self.link("https://example.test/different", title="Unrelated")
        self.link("https://example.test/a/%2e./work", title="Alias")
        page = self.store.view("owner", "changes", {"scope": scope, "cursor": cursor, "pin_topic": "t1"})
        self.assertEqual([i["resource_id"] for i in page["items"] if i["resource_kind"] == "pin_workspace"], ["t1"])
        self.assertNotIn("Alias", str(page))

    def test_pin_window_rechecks_outcome_access_on_every_read(self):
        actor = "other-reader"
        self.participation(actor, True)
        self.member(True)
        self.committed(self.link_pin(self.link(), actor=actor))
        scope = {"kind": "actor", "id": actor}
        cursor = self.store.view(actor, "changes", {"scope": scope})["checkpoint"]
        self.member(False)
        self.link(title="Private update", revision=1)
        page = self.store.view(actor, "changes", {"scope": scope, "cursor": cursor, "pin_topic": "t1"})
        self.assertNotIn("error", page)
        self.assertNotIn("pin_workspace", str(page))

    def test_newest_alias_rename_and_unpin_by_either_identity(self):
        url, alias = "https://example.test/work", "https://example.test/a/%2e./work"
        with patch("aim_next.workspace_links._now_ms", return_value=100):
            first = self.link(url)
            self.committed(self.link_pin(first))
            second = self.link(alias, "Second")
        self.rejected(self.link_pin(first), "FORBIDDEN")
        self.assertFalse(self.committed(self.link_pin(second))["changed"])
        self.assertEqual(self.pins(), [dict(kind="link", id=str(first), link_seq=second, url=alias, title="Second")])
        with patch("aim_next.workspace_links._now_ms", return_value=101):
            self.link(alias, "Renamed", revision=1)
        self.assertEqual(self.pins()[0]["title"], "Renamed")
        self.assertTrue(self.committed(self.link_pin(second, False))["changed"])
        self.committed(self.link_pin(second))
        with patch("aim_next.workspace_links._now_ms", return_value=102):
            self.link(url, "First again", revision=1)
        self.assertFalse(self.committed(self.link_pin(first))["changed"])
        self.assertEqual(self.pins(), [dict(kind="link", id=str(second), link_seq=first, url=url, title="First again")])
        self.assertTrue(self.committed(self.link_pin(second, False))["changed"])
        self.assertEqual(self.pins(), [])

    def test_removed_group_never_falls_back_and_can_be_restored_or_unpinned(self):
        seq = self.link()
        self.committed(self.link_pin(seq))
        alias = "https://example.test/./work"
        hidden = self.link(alias, "Removed title", removed=True)
        gone = [dict(kind="link", id=str(seq), gone=True)]
        self.assertEqual(self.pins(), gone)
        for target in (hidden, seq):
            self.rejected(self.link_pin(target), "FORBIDDEN")
        self.link(alias, "Restored", revision=1)
        self.assertFalse(self.committed(self.link_pin(hidden))["changed"])
        self.assertEqual(self.pins()[0]["title"], "Restored")
        self.link(alias, "Removed again", removed=True, revision=2)
        self.assertEqual(self.pins(), gone)
        self.assertTrue(self.committed(self.link_pin(seq, False))["changed"])
        self.assertEqual(self.pins(), [])

    def test_topic_guest_cannot_read_or_add_but_can_unpin_after_access_loss(self):
        actor = "other-reader"
        self.participation(actor, True)
        seq = self.link(title="Private title")
        self.rejected(self.traced(lambda: self.link_pin(seq, actor=actor), 0), "FORBIDDEN")
        self.member(True)
        self.committed(self.link_pin(seq, actor=actor))
        self.assertEqual(self.pins(actor)[0]["title"], "Private title")
        self.member(False)
        self.assertEqual(self.traced(lambda: self.pins(actor), 0), [dict(kind="link", id=str(seq), gone=True)])
        self.rejected(self.link_pin(seq, actor=actor), "FORBIDDEN")
        self.assertTrue(self.committed(self.link_pin(seq, False, actor=actor))["changed"])
        self.member(True)
        self.assertEqual(self.pins(actor), [])

    def test_sequence_shape_scope_and_reader(self):
        seq = self.link()
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Elsewhere", "team": []}))
        self.rejected(self.link_pin(self.link(workspace="w2")), "FORBIDDEN")
        self.rejected(self.link_pin(seq, actor="agent-a"), "FORBIDDEN")
        self.rejected(self.link_pin(9223372036854775807), "FORBIDDEN")
        for invalid in (True, False, 0, -1, str(seq), 1.0, None, 9223372036854775808):
            for state in (True, False):
                self.rejected(self.link_pin(invalid, state), "INVALID_ARGUMENT")
        for fields in ({"message_id": str(seq)}, {"link_seq": seq, "url": "ignored"}):
            self.rejected(self.command("topic_pin.set", {"kind": "link", "pinned": True},
                                       dict(fields, topic_id="t1")), "INVALID_ARGUMENT")
        self.assertEqual(self.pins(), [])

    def test_one_read_shared_capacity_and_reclaim_only_when_full(self):
        self.committed(self.memory(item="note", actor="owner"))
        self.committed(self.command("topic_pin.set", {"kind": "page", "pinned": True},
                                    {"topic_id": "t1", "item_id": "note"}))
        self.traced(self.pins, 0)
        ids = [self.link(f"https://example.test/{i}") for i in range(50)]
        for seq in ids[:-1]:
            self.committed(self.link_pin(seq))
        before = self.traced(self.pins, 1)
        self.assertEqual(len(before), 50)
        alias = self.link("https://example.test/./0")
        self.assertFalse(self.committed(self.traced(lambda: self.link_pin(alias), 1))["changed"])
        self.rejected(self.traced(lambda: self.link_pin(ids[-1]), 1), "PIN_LIMIT")
        self.link("https://example.test/./0", removed=True, revision=1)
        self.assertEqual(self.pins()[1], dict(kind="link", id=str(ids[0]), gone=True))
        self.assertTrue(self.committed(self.traced(lambda: self.link_pin(ids[-1]), 1))["changed"])
        after = self.traced(self.pins, 1)
        self.assertEqual(after[:-1], before[:1] + before[2:])
        self.assertEqual(after[-1]["link_seq"], ids[-1])
        self.link("https://example.test/1", removed=True, revision=1)
        self.committed(self.traced(lambda: self.command("topic_pin.set", {"kind": "message", "pinned": True},
                                                        {"topic_id": "t1", "message_id": self.opening["id"]}), 1))
        self.assertNotIn(str(ids[1]), [p["id"] for p in self.pins() if p["kind"] == "link"])
