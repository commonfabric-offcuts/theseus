"""Core storage and projections for personal dossier views (1907)."""

from __future__ import annotations

import json
from unittest.mock import patch

from aim_next import dossier_defaults
from aim_next.store import Store
from test_stacks import StackCase


class DossierDefaultsCase(StackCase):
    def defaults(self, revision, args, *, topic="t1", actor="owner", op=None):
        return self.command("dossier_defaults.set", args, {"topic_id": topic},
                            {"default_revision": revision}, actor=actor, op=op)

    def settings(self, revision, args, **kwargs):
        return self.command("dossier_settings.set", args, expected={"settings_revision": revision}, **kwargs)

    def test_settings_owner_validation_retry_and_public_shape(self):
        def capabilities(actor="owner"):
            return self.store.view(actor, "capabilities", {})

        key = "dossier-settings:owner"
        initial = {"view": "cards", "count": 7, "revision": 0}
        self.assertEqual(capabilities()["dossier_settings"], initial)
        self.assertNotIn("dossier_settings", capabilities("agent-a"))
        self.assertFalse(self.committed(self.settings(0, {"count": 7}))["changed"])
        for args in ({}, {"view": None}, {"view": "Cards"}, {"view": []}, {"count": None},
                     {"count": 7.0}, {"count": True}, {"count": 8}, {"view": "chat", "history": []}):
            self.rejected(self.settings(0, args), "INVALID_ARGUMENT")
        self.rejected(self.settings(0, {"view": "chat"}, actor="agent-a"), "FORBIDDEN")
        delegated = self.envelope("dossier_settings.set", {}, {"view": "chat"}, {"settings_revision": 0})
        with patch("aim_next.delegation.enabled", return_value=True):
            self.rejected(self.store.command("agent-a", dict(delegated, for_actor="owner", for_workspace="w1")),
                          "DELEGATION_SCOPE")
        self.rejected(self.settings(0, {"view": "chat"}, target={"topic_id": "t1"}), "INVALID_ARGUMENT")
        self.rejected(self.command("dossier_settings.set", {"count": 5}), "INVALID_ARGUMENT")
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key=?", (key,)), [])
        self.assertNotEqual(dossier_defaults.settings_key("a:x"), dossier_defaults.settings_key("a%3Ax"))
        first = self.settings(0, {"view": "chat", "count": 5}, op="global-switch")
        self.assertEqual(self.committed(first), dict(view="chat", count=5, revision=1, changed=True))
        self.assertEqual(self.settings(0, {"view": "chat", "count": 5}, op="global-switch"), first)
        self.rejected(self.settings(0, {"view": "cards"}), "REVISION_CONFLICT")
        self.assertEqual(capabilities("other-reader")["dossier_settings"], initial)
        self.assertEqual(capabilities()["dossier_settings"], dict(view="chat", count=5, revision=1))
        self.assertFalse(self.committed(self.settings(1, {"view": "chat"}))["changed"])
        self.assertEqual(self.sql("SELECT scope_kind,scope_id,resource_id FROM changes WHERE resource_kind='dossier_settings'"),
                         [("actor", "owner", "owner")])
        self.committed(self.settings(1, {"count": 15}))
        self.assertEqual(len(json.loads(self.sql("SELECT value FROM metadata WHERE key=?", (key,))[0][0])["history"]), 1)

    def test_two_topic_boundaries_overrides_and_return_to_settings(self):
        self.new_topic()
        old = self.post("Before any setting")
        self.committed(self.settings(0, {"view": "chat", "count": 30}))
        chat = self.post("Follows Settings")
        also = self.post("Other topic", actor="owner", topic="target")
        self.committed(self.defaults(0, {"view": "cards", "count": 7}))
        cards = self.post("Topic Cards")
        self.committed(self.settings(1, {"view": "cards", "count": 7}))
        self.committed(self.settings(2, {"view": "chat", "count": 15}))
        still = self.post("Still Cards")
        self.assertEqual(self.read("topic_opening")["feed"]["reply_count"], 7)
        self.assertEqual(self.read("topic_opening", topic="target")["feed"]["reply_count"], 15)
        self.assertEqual(self.read("stack_positions", topic="target", message_ids=[also])["items"][0]["stack_position"]["view"], "chat")
        self.committed(self.defaults(1, {"view": None}))
        again = self.post("Chat again")
        self.assertEqual(self.read("topic_opening")["feed"]["reply_count"], 7)
        self.committed(self.defaults(2, {"count": None}))
        self.assertFalse(self.committed(self.defaults(3, {"view": None, "count": None}))["changed"])
        self.committed(self.settings(3, {"view": "cards", "count": 5}))
        last = self.post("Follows the last switch")
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)
        roots = [old, chat, cards, still, again, last]
        modes = ["cards", "chat", "cards", "cards", "chat", "cards"]
        self.assertEqual(self.positions(*roots), modes)
        self.read("topic_opening")
        with patch.object(dossier_defaults, "_settings", wraps=dossier_defaults._settings) as lookup:
            feed = self.read("topic_opening")["feed"]
            self.assertEqual(lookup.call_count, 1)
        self.assertEqual((feed["default_view"], feed["reply_count"]), ("cards", 5))
        self.assertEqual(feed["dossier_settings"], {"view": "cards", "count": 5, "revision": 4})
        self.assertEqual(feed["dossier_overrides"], {"view": None, "count": None})
        rendered = {d["root_id"]: d["view"] for d in feed["dossiers"]}
        self.assertEqual([rendered[r] for r in roots], modes)
        self.committed(self.choice(chat, 0, view="cards"))
        self.assertEqual(self.positions(chat), ["cards"])
        self.committed(self.choice(chat, 1, view=None))
        self.assertEqual(self.positions(chat), ["chat"])

    def test_legacy_cards_and_seven_follow_without_rewriting_history_on_read(self):
        old = self.post("Before the topic switched")
        start = self.sql("SELECT max(seq) FROM messages")[0][0]
        chat = self.post("Previous topic choice")
        end = self.sql("SELECT max(seq) FROM messages")[0][0]
        legacy = json.dumps(dict(revision=2, initial="cards", view="cards", count=7,
                                 history=[dict(after_seq=start, view="chat"), dict(after_seq=end, view="cards")]))
        self.sql("INSERT INTO metadata(key,value) VALUES ('dossier-defaults:owner:t1',?)", (legacy,))
        back = self.post("Old Cards")
        self.committed(self.settings(0, {"view": "chat", "count": 30}))
        now = self.post("Follows current Settings")
        self.assertEqual(self.positions(old, chat, back, now), ["cards", "chat", "cards", "chat"])
        feed = self.read("topic_opening")["feed"]
        self.assertEqual((feed["default_view"], feed["reply_count"]), ("chat", 30))
        self.assertEqual(self.saved(), json.loads(legacy))
        self.committed(self.defaults(2, {"count": 7}))
        self.assertEqual(self.positions(old, chat, back, now), ["cards", "chat", "cards", "chat"])
        self.assertEqual(self.read("topic_opening")["feed"]["reply_count"], 7)

    def choice(self, root, revision, **args):
        return self.command("stack.level", args, {"message_id": root}, {"level_revision": revision})

    def read(self, name, actor="owner", topic="t1", **args):
        result = self.store.view(actor, name, dict(args, topic_id=topic))
        self.assertNotIn("error", result, result)
        return result

    def positions(self, *ids, actor="owner"):
        page = self.read("stack_positions", actor, message_ids=list(ids))
        return [item["stack_position"]["view"] for item in page["items"]]

    def saved(self):
        return json.loads(self.sql("SELECT value FROM metadata WHERE key='dossier-defaults:owner:t1'")[0][0])

    def new_topic(self):
        target = {"opening_id": "defaults-destination"}
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": "target", "title": "Target topic",
            "participants": [], "body": "", "attachments": [],
        }, target, {"opening_revision": 0}))
        self.committed(self.command("opening.publish", target=target, expected={"opening_revision": 1}))

    def test_legacy_noop_and_partial_writes_share_one_revision(self):
        root = self.post()
        self.committed(self.choice(root, 0, level="folded"))
        self.assertEqual(json.loads(self.rows("level")[0][3]), {"level": "folded"})
        self.assertIsNone(self.acts(root)["view"])
        same = self.committed(self.choice(root, 1, level="folded"))
        self.assertEqual((same["changed"], same["level_revision"], same["view"]), (False, 1, None))
        self.assertEqual(len(self.rows("level")), 1)
        view = self.committed(self.choice(root, 1, view="chat"))
        self.assertEqual((view["level"], view["view"], view["level_revision"]), ("folded", "chat", 2))
        self.rejected(self.choice(root, 1, level="open"), "REVISION_CONFLICT")
        changed = self.committed(self.choice(root, 2, level=None))
        self.assertEqual((changed["level"], changed["view"]), (None, "chat"))
        self.assertEqual(self.acts(root)["view"], "chat")
        self.assertEqual(self.positions(root, actor="agent-a"), ["cards"])
        cleared = self.committed(self.choice(root, 3, view=None))
        self.assertEqual((cleared["changed"], cleared["level_revision"], cleared["view"]), (True, 4, None))
        self.assertEqual(self.positions(root), ["cards"])
        self.assertFalse(self.committed(self.choice(root, 4, level=None, view=None))["changed"])

    def test_join_then_split_respects_the_visible_canonical_root(self):
        target, source = self.post("Target"), self.post("Source")
        self.committed(self.choice(source, 0, level="open", view="chat"))
        self.committed(self.join(source, target))
        self.assertEqual(self.positions(source), ["cards"])
        self.rejected(self.choice(source, 1, view="cards"), "STACK_CHANGED")
        self.committed(self.join(source, None, revision=1))
        self.assertEqual(self.positions(source), ["chat"])

    def test_first_switch_late_reply_reorder_reopen_and_second_switch(self):
        old = self.post("Cards")
        self.committed(self.defaults(0, {"view": "chat"}))
        new = self.post("Chat")
        reply = self.post("Late reply", actor="owner", reply_to=old,
                          reply_without_quote="Exercise a late reply after changing the default")
        self.committed(self.act("stack.place", old, {"key": 9999}))
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)
        self.assertEqual(self.positions(old, new, reply), ["cards", "chat", "cards"])
        self.committed(self.defaults(1, {"view": "cards"}))
        last = self.post("Cards again")
        self.assertEqual(self.positions(old, new, reply, last), ["cards", "chat", "cards", "cards"])
        self.assertEqual(self.positions(new, actor="agent-a"), ["cards"])
        self.committed(self.choice(new, 0, view="cards"))
        self.assertEqual(self.positions(new), ["cards"])
        self.committed(self.choice(new, 1, view=None))
        self.assertEqual(self.positions(new), ["chat"])

    def test_same_boundary_replaces_only_the_last_choice_and_count_changes_preserve_history(self):
        old = self.post()
        first = self.defaults(0, {"view": "chat", "count": 5}, op="first-switch")
        self.committed(first)
        self.assertEqual(self.defaults(0, {"view": "chat", "count": 5}, op="first-switch"), first)
        self.rejected(self.defaults(0, {"count": 15}), "REVISION_CONFLICT")
        self.committed(self.defaults(1, {"view": "cards"}))
        self.committed(self.defaults(2, {"view": "chat"}))
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (old,))[0][0]
        history = [{"after_seq": seq, "view": "chat"}]
        self.assertEqual(self.saved()["history"], history)
        self.assertEqual(self.saved()["count"], 5)
        new = self.post()
        result = self.committed(self.defaults(3, {"count": 30}))
        self.assertEqual(result, {"default_view": "chat", "reply_count": 30, "changed": True, "default_revision": 4})
        self.assertEqual(self.saved()["history"], history)
        same = self.committed(self.defaults(4, {"count": 30, "view": "chat"}))
        self.assertEqual((same["changed"], same["default_revision"]), (False, 4))
        self.assertEqual(self.positions(old, new), ["cards", "chat"])

    def test_move_out_before_switch_and_return_never_rewinds_the_boundary(self):
        self.new_topic()
        self.committed(self.defaults(0, {"view": "chat"}))
        moved = self.post("Moves away")
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (moved,))[0][0]
        self.committed(self.command("stack.move", {"topic_id": "target"}, {"message_id": moved},
                                    {"source_topic_id": "t1", "move_revision": 0}))
        self.committed(self.defaults(1, {"view": "cards"}))
        self.assertEqual(self.saved()["history"][-1]["after_seq"], seq)
        self.committed(self.defaults(2, {"view": "chat"}))
        self.committed(self.defaults(3, {"view": "cards"}))
        boundaries = [item["after_seq"] for item in self.saved()["history"]]
        self.assertEqual(len(boundaries), 2)
        self.assertLess(boundaries[0], boundaries[1])
        self.committed(self.command("stack.move", {"topic_id": "t1"}, {"message_id": moved},
                                    {"source_topic_id": "target", "move_revision": 1}))
        self.assertEqual(self.positions(moved, self.post("Later")), ["chat", "cards"])

    def test_opening_cache_and_count_use_one_snapshot_without_history_or_extra_preview_replies(self):
        def content():
            return json.loads(self.sql("SELECT value FROM metadata WHERE key='health_light'")[0][0])["browser_content"]

        self.new_topic()
        empty = self.read("topic_opening", topic="target")["feed"]
        self.assertEqual((empty["default_view"], empty["reply_count"], empty["default_revision"]), ("cards", 7, 0))
        self.assertEqual(empty["dossiers"], [])
        old = self.post("Old root")
        self.read("topic_opening")
        before = content()
        self.committed(self.defaults(0, {"view": "chat", "count": 30}))
        self.assertGreater(content(), before)
        updated = self.read("topic_opening")["feed"]
        self.assertEqual((updated["default_view"], updated["reply_count"], updated["default_revision"]), ("chat", 30, 1))
        self.assertEqual(self.read("topic_opening", topic="target")["feed"]["reply_count"], 7)
        new = self.post("New root")
        replies = [self.post("Reply %d" % i, actor="owner", reply_to=new,
                             reply_without_quote="Fill the preview with ordinary replies") for i in range(8)]
        self.read("topic_opening")  # Warm caches and finish first-exposure recording.
        with patch.object(dossier_defaults, "_read", wraps=dossier_defaults._read) as lookup:
            opening = self.read("topic_opening")
            self.assertEqual(lookup.call_count, 1)
        feed = opening["feed"]
        self.assertLessEqual(len(feed["items"]), 32)
        self.assertCountEqual([i["id"] for i in feed["items"] if i["id"] in replies], replies[-2:])
        by_root = {d["root_id"]: d["view"] for d in feed["dossiers"]}
        self.assertEqual((by_root[old], by_root[new]), ("cards", "chat"))
        totals = {d["root_id"]: d.get("reply_total") for d in feed["dossiers"]}
        self.assertEqual((totals[old], totals[new]), (None, len(replies)))
        cursor = next(d["message_cursor"] for d in feed["dossiers"] if d["root_id"] == new)
        self.assertIsNotNone(cursor)
        filled = self.read("topic_messages", dossier_id=new, cursor=cursor, limit=5, exchange_layout=True)
        self.assertEqual(filled["reply_total"], len(replies))
        self.assertCountEqual([i["id"] for i in filled["items"]], replies[-7:-2])
        earlier = self.read("topic_messages", dossier_id=new, cursor=filled["next_cursor"], limit=12, exchange_layout=True)
        self.assertEqual([i["id"] for i in earlier["items"]], replies[:1])
        self.assertIsNone(earlier["next_cursor"])
        # The two change cursors use after_seq independently of dossier preferences.
        topic_seq = opening["topic_changes"]["checkpoint"].pop("after_seq")
        actor_seq = opening["actor_changes"]["checkpoint"].pop("after_seq")
        self.assertIs(type(topic_seq), int)
        self.assertEqual(topic_seq, actor_seq)
        encoded = json.dumps(opening)
        for key in ("after_seq", "history", "initial", "root_seq"):
            self.assertNotIn('"' + key + '":', encoded)

    def test_labeled_chat_keeps_preview_and_counts_at_cursor_after_new_arrivals(self):
        self.committed(self.defaults(0, {"view": "chat", "count": 7}))
        root = self.post("Coordination")
        labels = [self.post(label, reply_to=root, exchange=label) for label in ("Signs", "Supplies")]
        replies = labels + [self.post("Note %d" % n, actor="owner", reply_to=root) for n in range(18)]
        self.committed(self.command("topic.read_through", {"seq": 9223372036854775807}, {"topic_id": "t1"}))

        def opening():
            feed = self.read("topic_opening")["feed"]
            row = next(d for d in feed["dossiers"] if d["root_id"] == root)
            visible = [item["id"] for item in feed["items"] if item["id"] in replies]
            return row, visible

        row, visible = opening()
        self.assertCountEqual(visible, replies[-2:])
        self.assertEqual((row["view"], row["earlier_count"]), ("chat", 18))
        for total in (20, 21):
            if total == 21:
                replies.append(self.post("New arrival", actor="owner", reply_to=root))
            page = self.read("topic_messages", dossier_id=root, cursor=row["message_cursor"],
                             exchange_layout=True, limit=5)
            self.assertEqual((page["reply_total"], page["earlier_count"]), (total, 13))
            self.assertEqual(len(page["items"]), 5)
        self.committed(self.choice(root, 0, view="cards"))
        cards, visible = opening()
        self.assertIsNone(cards["message_cursor"])
        self.assertCountEqual(visible, replies)

    def test_reply_only_page_and_scoped_refresh_follow_override_and_revision(self):
        root = self.post()
        replies = [self.post("Reply %d" % i, actor="owner", reply_to=root,
                             reply_without_quote="Page back through replies") for i in range(5)]
        self.committed(self.choice(root, 0, view="chat"))
        page = self.read("topic_messages", direction="before", limit=2)
        self.assertCountEqual([i["id"] for i in page["items"]], replies[-2:])
        for item in page["items"]:
            pos = item["stack_position"]
            self.assertEqual((pos["root_id"], pos["view"], pos["level_revision"]), (root, "chat", 1))
        self.committed(self.choice(root, 1, view="cards"))
        fresh = self.read("stack_positions", message_ids=replies, position_format="root-table-v1")
        pos = fresh["positions"][root]
        self.assertEqual((pos["view"], pos["level_revision"]), ("cards", 2))

    def test_invalid_or_unreadable_writes_and_ambiguous_ids(self):
        root = self.post()
        for args in ({"view": "bubble"}, {"view": []}, {"view": False}, {"view": "cards", "extra": 1}):
            self.rejected(self.choice(root, 0, **args), "INVALID_ARGUMENT")
        for args in ({}, {"view": "other"}, {"count": 0}, {"count": 7.0},
                     {"count": True}, {"view": "chat", "history": []}):
            self.rejected(self.defaults(0, args), "INVALID_ARGUMENT")
        self.rejected(self.command("dossier_defaults.set", {"view": "chat"}, {"topic_id": "t1"}), "INVALID_ARGUMENT")
        for actor in ("agent-a", "other-reader"):
            self.rejected(self.defaults(0, {"view": "chat"}, actor=actor), "FORBIDDEN")
        self.assertNotEqual(dossier_defaults._key("a:b", "c"), dossier_defaults._key("a", "b:c"))
        self.assertNotEqual(dossier_defaults._key("a:b", "c"), dossier_defaults._key("a%3Ab", "c"))
        self.assertEqual(self.rows("level"), [])
        self.assertEqual(self.read("topic_dossiers")["default_revision"], 0)
