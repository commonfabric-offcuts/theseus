from __future__ import annotations

import sqlite3
from unittest.mock import patch

from aim_next.migrations import MigrationError, STEPS, migrate
from aim_next.store import SCHEMA_VERSION
from aim_next import workspace_links
from aim_next.contract import LIMITS
from reader_fixture import ReaderCase
from legacy_assignments import resource
import test_outcome_links_1021
import test_workspace_link_batch_249


class LinkAssignmentHistoryCase(ReaderCase):
    saved = test_outcome_links_1021.OutcomeLinksCase.saved
    read_links = test_outcome_links_1021.OutcomeLinksCase.read
    remove_links = test_workspace_link_batch_249.WorkspaceLinkBatchCase.remove_links
    undo_links = test_workspace_link_batch_249.WorkspaceLinkBatchCase.undo_links

    def visible_links(self):
        with sqlite3.connect(self.path) as db:
            db.row_factory = sqlite3.Row
            groups = workspace_links.saved_link_groups(db, "w1")
        return {rows[0]["seq"] for rows in groups.values() if not rows[0]["removed"]}

    def membership(self, present):
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": present},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))

    def test_both_spellings_share_the_browser_winner_and_restore(self):
        first_url, alias_url = "https://example.test/guide", "https://example.test/work/%2e./guide"
        with patch("aim_next.workspace_links._now_ms", return_value=100):
            first = self.committed(self.saved(url=first_url))["link"]["seq"]
        resource(self.path, "link", first)
        self.assertEqual(self.visible_links(), {first})
        with patch("aim_next.workspace_links._now_ms", return_value=100):
            alias = self.committed(self.saved(url=alias_url))["link"]["seq"]
        self.assertEqual(self.visible_links(), {alias})
        resource(self.path, "link", alias)
        with patch("aim_next.workspace_links._now_ms", return_value=101):
            self.committed(self.saved(url=alias_url, revision=1, removed=True))
        self.assertEqual(self.visible_links(), set())
        with patch("aim_next.workspace_links._now_ms", return_value=102):
            self.committed(self.saved(url=alias_url, revision=2))
        self.assertEqual(self.visible_links(), {alias})
        self.assertEqual([(row["seq"], row["revision"]) for row in self.read_links()["items"]],
                         [(alias, 3), (first, 1)])

    def test_batch_tombstone_removal_and_undo_settle_other_spellings(self):
        first_url, alias_url = "https://example.test/guide", "https://example.test/work/../guide"
        seq = self.committed(self.saved(url=first_url))["link"]["seq"]
        resource(self.path, "link", seq)
        self.committed(self.remove_links((alias_url, 0), op="tombstone"))
        self.assertEqual(self.visible_links(), set())
        self.committed(self.undo_links("tombstone"))
        self.assertEqual(self.visible_links(), {seq})
        self.committed(self.remove_links((first_url, 1), op="remove-saved"))
        self.assertEqual(self.visible_links(), set())
        self.committed(self.undo_links("remove-saved"))
        self.assertEqual(self.visible_links(), {seq})
        self.assertEqual([(r["url"], r["revision"]) for r in self.read_links()["items"]], [(first_url, 3)])

    def test_scope_reader_privacy_no_preview_and_closed_outcome(self):
        seq = self.committed(self.saved())["link"]["seq"]
        self.participation("other-reader", True)
        self.membership(True)
        resource(self.path, "link", seq)
        resource(self.path, "link", seq, actor="other-reader", name="Mine")
        self.membership(False)
        self.assertEqual(self.read_links()["items"][0]["seq"], seq)
        self.rejected(self.read_links("other-reader"), "FORBIDDEN")
        self.membership(True)
        self.assertEqual(self.read_links("other-reader")["items"][0]["seq"], seq)
        for actor in ("owner", "other-reader", "agent-a"):
            self.assertNotIn("tags", self.read_links(actor)["items"][0])
        self.assertEqual(self.sql("SELECT scope_kind,scope_id FROM changes WHERE resource_kind='link_tags' ORDER BY seq"),
                         [("actor", "other-reader"), ("actor", "other-reader")])
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("outcome.end_set", {"state": "archived"},
                      {"workspace_id": "w1"}, {"workspace_revision": version}))
        self.assertFalse(self.read_links()["reader_may_write"])

    def test_link_writer_fence_keeps_cleared_tag_history(self):
        seq = self.committed(self.saved())["link"]["seq"]
        before, after = next((before, after) for before, after, up, _, _ in STEPS
                             if up is workspace_links.LINK_TAG_UP)
        self.assertEqual(migrate(self.path, "test-instance", self.binding, before)["schema_version"], before)
        self.assertEqual(migrate(self.path, "test-instance", self.binding, after)["schema_version"], after)
        migrate(self.path, "test-instance", self.binding, SCHEMA_VERSION)
        resource(self.path, "link", seq, cleared=True)
        with self.assertRaises(MigrationError) as refusal:
            migrate(self.path, "test-instance", self.binding, before)
        self.assertEqual(refusal.exception.code, "RECORDS_WOULD_BE_LOST")

    def test_browser_comparison_preserves_queries_fragments_and_empty_path_elements(self):
        cases = {
            "/%2e": "/", "/%2e./a?": "/a?", "/a//b/..#keep": "/a//#keep",
            "/a/../%2f": "/%2f", "/a/..//other?x=%2E": "//other?x=%2E",
        }
        for raw, result in cases.items():
            with self.subTest(raw=raw):
                self.assertEqual(workspace_links.comparison_url(workspace_links.canonical_url("HTTPS://Example.test:443" + raw)),
                                 "https://example.test" + result)

    def test_legacy_ipv4_aliases_and_invalid_numeric_hosts(self):
        legacy = "https://127.1/guide"
        canonical = "https://127.0.0.1/guide"
        self.sql("INSERT INTO workspace_links(workspace_id,url,title,revision,removed,by_actor,ms) "
                 "VALUES ('w1',?,'Historical',1,0,'owner',100)", (legacy,))
        first = self.sql("SELECT seq FROM workspace_links WHERE url=?", (legacy,))[0][0]
        resource(self.path, "link", first)
        with patch("aim_next.workspace_links._now_ms", return_value=100):
            self.assertEqual(self.committed(self.saved(url=legacy, revision=1, removed=True))["link"]["seq"], first)
            self.assertEqual(self.visible_links(), set())
            self.committed(self.saved(url=legacy, revision=2))
        with patch("aim_next.workspace_links._now_ms", return_value=101):
            second = self.committed(self.saved(url=canonical))["link"]["seq"]
        resource(self.path, "link", second)
        self.assertEqual(self.visible_links(), {second})
        invalid = "https://127.16777216/guide"
        self.sql("INSERT INTO workspace_links(workspace_id,url,title,revision,removed,by_actor,ms) "
                 "VALUES ('w1',?,'Invalid historical address',1,0,'owner',100)", (invalid,))
        self.assertIsNone(workspace_links.comparison_url(invalid))
        self.assertEqual(self.visible_links(), {second})

    def test_navigation_keeps_ascii_domains_from_older_saved_address_writers(self):
        # Current Chromium and WebKit accept these addresses. Node's older
        # WHATWG parser still applies strict validation to some of the labels.
        for host in ("xn--abc-", "xn--62g", "xn--9ca42k", "xn--9ca487i", "xn--zca", "xn--mgba3gch31f060k"):
            url = "https://" + host + ".test/guide"
            with self.subTest(host=host):
                self.assertEqual(workspace_links.comparison_url(url), url)

    def test_update_settles_only_the_changed_navigation_group(self):
        first = self.committed(self.saved())["link"]["seq"]
        second = self.committed(self.saved(url="https://other.test/"))["link"]["seq"]
        resource(self.path, "link", first)
        resource(self.path, "link", second)
        other, original = self.read_links()["items"]
        self.assertEqual((other["seq"], original["seq"]), (second, first))
        self.committed(self.saved(revision=1, removed=True))
        self.assertEqual(self.visible_links(), {second})
        after, removed = self.read_links()["items"]
        self.assertEqual(after, other)
        self.assertEqual((removed["seq"], removed["removed"]), (first, True))

    def test_visible_historical_contextual_joiner_keeps_its_write_key(self):
        url = "https://xn--mgba3gch31f060k.test/a"
        self.rejected(self.saved(url=url), "INVALID_ARGUMENT")
        self.sql("INSERT INTO workspace_links(workspace_id,url,title,revision,removed,by_actor,ms) "
                 "VALUES ('w1',?,'Historical',1,0,'owner',100)", (url,))
        seq = self.sql("SELECT seq FROM workspace_links WHERE url=?", (url,))[0][0]
        resource(self.path, "link", seq)
        self.assertEqual(self.visible_links(), {seq})
        self.committed(self.saved(url=url, revision=1, removed=True))
        self.assertEqual(self.visible_links(), set())
        self.committed(self.saved(url=url, revision=2))
        self.assertEqual(self.visible_links(), {seq})

    def test_navigation_key_can_expand_past_the_limit_of_a_stored_address(self):
        prefix = "https://127.1/"
        url = prefix + "a" * (LIMITS["link_url_utf8_bytes"] - len(prefix))
        self.rejected(self.saved(url=url), "INVALID_ARGUMENT")
        self.sql("INSERT INTO workspace_links(workspace_id,url,title,revision,removed,by_actor,ms) "
                 "VALUES ('w1',?,'Historical',1,0,'owner',100)", (url,))
        seq = self.sql("SELECT seq FROM workspace_links WHERE url=?", (url,))[0][0]
        key = workspace_links.comparison_url(url)
        self.assertEqual(key, url.replace("127.1", "127.0.0.1", 1))
        resource(self.path, "link", seq)
        self.assertEqual(self.visible_links(), {seq})
        self.committed(self.saved(url=url, revision=1, removed=True))
        self.assertEqual(self.visible_links(), set())
