from __future__ import annotations

import fcntl
import io
import json
import os
from pathlib import Path
import sqlite3
from unittest import mock

from aim_next import admin, conversation, migrations, recovery_io
from aim_next import store as store_module
from aim_next.authority import Authority, AuthorityError
from aim_next.contract import StoreError
from aim_next.migrations import MigrationError, migrate as migrate_store
from aim_next.profile import load_profile
from aim_next.store import SCHEMA_VERSION, Store
import test_store as fixtures
from tests.historical_fixture import post_fields, restore_frozen_layout


def migrate(path, instance, binding, target=None):
    """Use the real migration without removing occupied records or bypassing guards."""
    return migrate_store(path, instance, binding, target)


def _pinned_layout(version):
    return (Path(__file__).parent / "fixtures" / f"schema_{version}.sql").read_text().splitlines()


SCHEMA_8_VERSION = "8"
SCHEMA_8 = _pinned_layout(SCHEMA_8_VERSION)
SCHEMA_9_VERSION = "9"
SCHEMA_9 = _pinned_layout(SCHEMA_9_VERSION)
SCHEMA_10_VERSION = "10"
SCHEMA_10 = _pinned_layout(SCHEMA_10_VERSION)
SCHEMA_11_VERSION = "11"
SCHEMA_11 = _pinned_layout(SCHEMA_11_VERSION)
# Version 12 as its step first stood: messages timed, what waits on each reader not yet ordered.
SCHEMA_12_EARLY = (Path(__file__).parent / "fixtures" / "schema_12_early.sql").read_text().splitlines()
SCHEMA_12_VERSION = "12"
SCHEMA_12 = _pinned_layout(SCHEMA_12_VERSION)
SCHEMA_13_VERSION = "13"
SCHEMA_13 = _pinned_layout(SCHEMA_13_VERSION)
SCHEMA_14_VERSION = "14"
SCHEMA_14 = _pinned_layout(SCHEMA_14_VERSION)
SCHEMA_15_VERSION = "15"
SCHEMA_15 = _pinned_layout(SCHEMA_15_VERSION)
SCHEMA_16_VERSION = "16"
SCHEMA_16 = _pinned_layout(SCHEMA_16_VERSION)
SCHEMA_17_VERSION = "17"
SCHEMA_17 = _pinned_layout(SCHEMA_17_VERSION)
SCHEMA_18_VERSION = "18"
SCHEMA_18 = _pinned_layout(SCHEMA_18_VERSION)
SCHEMA_19_VERSION = "19"
SCHEMA_19 = _pinned_layout(SCHEMA_19_VERSION)
SCHEMA_20_VERSION = "20"
SCHEMA_20 = _pinned_layout(SCHEMA_20_VERSION)
SCHEMA_21_VERSION = "21"
SCHEMA_21 = _pinned_layout(SCHEMA_21_VERSION)
SCHEMA_22_VERSION = "22"
SCHEMA_22 = _pinned_layout(SCHEMA_22_VERSION)
SCHEMA_23_VERSION = "23"
SCHEMA_23 = _pinned_layout(SCHEMA_23_VERSION)
SCHEMA_24_VERSION = "24"
SCHEMA_24 = _pinned_layout(SCHEMA_24_VERSION)
SCHEMA_25_VERSION = "25"
SCHEMA_25 = _pinned_layout(SCHEMA_25_VERSION)
# Release 22's layout, read from a fresh instance of its code: version 26 changed no layout.
SCHEMA_26_VERSION = "26"
SCHEMA_26 = _pinned_layout(SCHEMA_26_VERSION)
# Whispers' layout, read from a fresh instance of its code (3c7730f).
SCHEMA_27_VERSION = "27"
SCHEMA_27 = _pinned_layout(SCHEMA_27_VERSION)
# The pipeline's step (item 84): the version it starts from and the one it makes,
# named here once, so a renumbering of the step changes only these two and the
# fixture's file name. It follows the conversation's step, so the layout before
# it is version 28's, read from a fresh instance of the conversation's code (32d5e0e).
BEFORE_PIPELINE, PIPELINE_VERSION = "28", "29"
SCHEMA_BEFORE_PIPELINE = (Path(__file__).parent / "fixtures" / ("schema_%s.sql" % BEFORE_PIPELINE)).read_text().splitlines()
# The step of an outcome's target, checks, kind and Reached (items 14, 104, 12),
# named the same way: the version it starts from (the pipeline's) and the one it
# makes. A renumbering of the step changes only these two and the fixture's file name.
BEFORE_CHECKS, CHECKS_VERSION = PIPELINE_VERSION, "30"
SCHEMA_BEFORE_CHECKS = (Path(__file__).parent / "fixtures" / ("schema_%s.sql" % BEFORE_CHECKS)).read_text().splitlines()
# The step that settles each conversation item an answerer's asking reply left
# New: the version it starts from and the one it makes, named here once, so a
# renumbering of the step changes only these two and the fixture's file name.
# It changes no layout, so the layout before it is the checks', read from a
# fresh instance of release 27's code (63521cd).
BEFORE_SETTLE, SETTLE_VERSION = CHECKS_VERSION, "31"
SCHEMA_BEFORE_SETTLE = (Path(__file__).parent / "fixtures" / ("schema_%s.sql" % BEFORE_SETTLE)).read_text().splitlines()
# The Health page's step keeps wake facts, the hosted turns still running and the
# runner's previous end. It follows the settling step, which changes no layout, so
# the layout before it is the settling step's.
BEFORE_HEALTH, HEALTH_VERSION = SETTLE_VERSION, str(int(SETTLE_VERSION) + 1)
SCHEMA_BEFORE_HEALTH = SCHEMA_BEFORE_SETTLE
# The reactions' step (thumbs-up and go-ahead answers on a message) follows the
# Health page's, so the layout before it is version 32's, read from a fresh
# instance of release 31's code (e1879db). Named here once, so a renumbering of
# the step changes only these two and the fixture's file name.
BEFORE_REACTIONS, REACTION_VERSION = HEALTH_VERSION, str(int(HEALTH_VERSION) + 1)
SCHEMA_BEFORE_REACTIONS = (Path(__file__).parent / "fixtures" / ("schema_%s.sql" % BEFORE_REACTIONS)).read_text().splitlines()
# The step of each person's own order of their outcomes and topics follows the
# reactions', so the layout before it is version 33's, read from a fresh
# instance of release 34's code (801085f). Named here once, so a renumbering of
# the step changes only these two and the fixture's file name.
BEFORE_ORDER, ORDER_VERSION = REACTION_VERSION, str(int(REACTION_VERSION) + 1)
SCHEMA_BEFORE_ORDER = (Path(__file__).parent / "fixtures" / ("schema_%s.sql" % BEFORE_ORDER)).read_text().splitlines()
# The step of what people record about messages in reply stacks follows the
# order's, so the layout before it is version 34's, read from a fresh instance
# of the order's code (e2d0b79).
BEFORE_STACKS, STACKS_VERSION = ORDER_VERSION, str(int(ORDER_VERSION) + 1)
SCHEMA_BEFORE_STACKS = (Path(__file__).parent / "fixtures" / ("schema_%s.sql" % BEFORE_STACKS)).read_text().splitlines()
# The step that keeps what an ask blocks (item 259) follows the stacks', so the
# layout before it is version 35's, read from a fresh instance of release 45's
# code (876b8c0). Named here once, so a renumbering of the step changes only
# these two and the fixture's file name.
BEFORE_BLOCKS, BLOCKS_VERSION = STACKS_VERSION, str(int(STACKS_VERSION) + 1)
SCHEMA_BEFORE_BLOCKS = (Path(__file__).parent / "fixtures" / ("schema_%s.sql" % BEFORE_BLOCKS)).read_text().splitlines()
# The step that lets a reader fold a message for themselves (item 356) follows
# the blocks', so the layout before it is version 36's, read from a fresh
# instance of release 56's code (89560d9). It widens the kinds message_acts
# takes, which SQLite changes only by building the table again. Named here
# once, so a renumbering of the step changes only these two and the fixture's
# file name.
BEFORE_FOLD, FOLD_VERSION = BLOCKS_VERSION, str(int(BLOCKS_VERSION) + 1)
SCHEMA_BEFORE_FOLD = (Path(__file__).parent / "fixtures" / ("schema_%s.sql" % BEFORE_FOLD)).read_text().splitlines()
# Version 37 layout from approved 356 (a75954a), carried unchanged in 7e2aaae.
SCHEMA_37 = (Path(__file__).parent / "fixtures" / "schema_37.sql").read_text().splitlines()
# The step that marks a Notebook revision a draft (items 371, 383, 391) follows
# 355's step (37->38, a reader's dossier set aside below More), so the layout
# before it is version 38's, read from a fresh instance of release 69's
# integration (ecb692d4). Named here once, so a renumbering of the step changes
# only these two and the fixture's file name.
BEFORE_DRAFT, DRAFT_VERSION = str(int(FOLD_VERSION) + 1), str(int(FOLD_VERSION) + 2)
SCHEMA_BEFORE_DRAFT = (Path(__file__).parent / "fixtures" / ("schema_%s.sql" % BEFORE_DRAFT)).read_text().splitlines()
# The step that lets a person edit their own message (item 228) follows the draft's, so the layout before it is
# version 39's, read from a fresh instance of release 71's code (7d706c7d). Named here once, so a renumbering of the
# step changes only these two and the fixture's file name.
BEFORE_EDIT, EDIT_VERSION = DRAFT_VERSION, str(int(DRAFT_VERSION) + 1)
SCHEMA_BEFORE_EDIT = (Path(__file__).parent / "fixtures" / ("schema_%s.sql" % BEFORE_EDIT)).read_text().splitlines()
# The step that keeps each message's edit session, what agents were handed and the horizon (item 452) follows the
# edit's, so the layout before it is version 40's, read from a fresh instance of release 72's code (ee7e51e6).
BEFORE_SESSION, SESSION_VERSION = EDIT_VERSION, str(int(EDIT_VERSION) + 1)
SCHEMA_BEFORE_SESSION = (Path(__file__).parent / "fixtures" / ("schema_%s.sql" % BEFORE_SESSION)).read_text().splitlines()
# The step that keeps the hosted judgment attached to a release (items 481, 482) follows the session's, so the
# layout before it is version 41's, read from a fresh instance of the live code at release/live73's 1795a758. Named
# here once, so a renumbering of the step changes only these two and the fixture's file name.
BEFORE_JUDGMENT, JUDGMENT_VERSION = SESSION_VERSION, str(int(SESSION_VERSION) + 1)
SCHEMA_BEFORE_JUDGMENT = (Path(__file__).parent / "fixtures" / ("schema_%s.sql" % BEFORE_JUDGMENT)).read_text().splitlines()
# The step that keeps who invited each agent into which outcome (item 525) follows the judgment's, so the layout
# before it is version 42's, read from a fresh instance of release 81's code (e73e6e1e), where 324 went live.
BEFORE_INVITES, INVITES_VERSION = JUDGMENT_VERSION, str(int(JUDGMENT_VERSION) + 1)
SCHEMA_BEFORE_INVITES = (Path(__file__).parent / "fixtures" / ("schema_%s.sql" % BEFORE_INVITES)).read_text().splitlines()
# The step that keeps what is said about skills and tools (item 17) follows the invitations', so the layout before it is
# version 43's, read from a fresh instance of train 21's code (756c298e), the base 17 was built on.
BEFORE_TOOLS, TOOLS_VERSION = INVITES_VERSION, str(int(INVITES_VERSION) + 1)
SCHEMA_BEFORE_TOOLS = (Path(__file__).parent / "fixtures" / ("schema_%s.sql" % BEFORE_TOOLS)).read_text().splitlines()
TOOL_TABLES = ("tool_uses", "tool_links", "tool_runs")
# The step that keeps each outcome's ends, archived, completed or brought back (item 404), was built on 43 beside the
# tools' step and landed after it, so it follows the tools' step: the layout before it is version 44's, read from a
# fresh instance of train 27's code (bd9f2f9c), where the tools' step is live.
BEFORE_ENDS, ENDS_VERSION = TOOLS_VERSION, str(int(TOOLS_VERSION) + 1)
SCHEMA_BEFORE_ENDS = (Path(__file__).parent / "fixtures" / ("schema_%s.sql" % BEFORE_ENDS)).read_text().splitlines()
# The step that lets the acts about messages hold a dossier's cover (item 624) follows the ends', so the layout before it
# is version 45's, read from a fresh instance of train 28's code (d8857386), the base 624 was built on.
BEFORE_COVERS, COVERS_VERSION = ENDS_VERSION, str(int(ENDS_VERSION) + 1)
SCHEMA_BEFORE_COVERS = (Path(__file__).parent / "fixtures" / ("schema_%s.sql" % BEFORE_COVERS)).read_text().splitlines()
# Version 45's acts table, then its indexes, as the fixture keeps them.
ACTS_BEFORE_COVERS = sorted((line.rstrip(";") for line in SCHEMA_BEFORE_COVERS if line.startswith("CREATE TABLE message_acts ")
                             or " ON message_acts(" in line), key=lambda line: not line.startswith("CREATE TABLE"))
DELIVERIES_BEFORE_EDIT = ("CREATE TABLE deliveries (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, message_id TEXT NOT NULL REFERENCES messages(id), "
                          "recipient_id TEXT NOT NULL REFERENCES actors(id), group_id INTEGER NOT NULL REFERENCES delivery_groups(id), "
                          "state TEXT NOT NULL DEFAULT 'pending', topic_id TEXT, UNIQUE(message_id,recipient_id))")
OLD_ACTS = ("CREATE TABLE message_acts (id INTEGER PRIMARY KEY AUTOINCREMENT, "
            "kind TEXT NOT NULL CHECK(kind IN ('star','deal','place','name','join')), "
            "message_id TEXT NOT NULL REFERENCES messages(id), topic_id TEXT NOT NULL REFERENCES topics(id), seq INTEGER NOT NULL, "
            "owner TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES actors(id), value TEXT NOT NULL, at_ms INTEGER NOT NULL, "
            "revision INTEGER NOT NULL CHECK(revision>0), UNIQUE(message_id,kind,owner,revision))")
TABLES = ("actors", "workspaces", "workspace_members", "topics", "topic_participants", "topic_summaries",
          "messages", "deliveries", "delivery_reasons", "delivery_groups", "operations", "changes",
          "drafts", "submissions", "metadata")


def schema(path):
    with sqlite3.connect(str(path)) as db:
        return sorted(row[0] for row in db.execute("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL"))


def frozen(statements):
    return sorted(statement.rstrip(";") for statement in statements)


SCHEMA_46_VERSION = "46"
SCHEMA_46 = _pinned_layout(SCHEMA_46_VERSION)
SCHEMA_47_VERSION = "47"
SCHEMA_47 = _pinned_layout(SCHEMA_47_VERSION)
SCHEMA_48_VERSION = "48"
SCHEMA_48 = _pinned_layout(SCHEMA_48_VERSION)


def step_back_by_hand(path, version):
    """Reconstruct the declared frozen layout, preserving shared occupied columns."""
    restore_frozen_layout(path, version, connect=sqlite3.connect)


class HistoricalMigrationCase(fixtures.StoreCase):
    """A schema-8 instance holding records written by the unchanged legacy commands."""

    VERSION, FIXTURE = SCHEMA_8_VERSION, SCHEMA_8
    LAYOUT = None  # the hand-built layout, when it is not simply VERSION

    def setUp(self):
        # This file tests pre-731 schema steps. Keep later admission records
        # out of these fixtures; the real publication/migration is tested in
        # test_dossier_order.py, without these fixture-only patches.
        patcher = mock.patch('aim_next.dossier_order.published')
        patcher.start()
        self.addCleanup(patcher.stop)
        super().setUp()
        self.create_topic()
        self.assertEqual(self.command("participation.set", {"actor_id": "agent-b", "present": True},
                                      {"topic_id": "t1"})["status"], "committed")
        self.prepare_historical_records()
        # The exact stored layout of the older version, proven against its frozen DDL.
        step_back_by_hand(self.path, self.LAYOUT or self.VERSION)
        self.assertEqual(schema(self.path), frozen(self.FIXTURE))
        self.profile = Path(self.temp.name) / "owner.json"
        fd = os.open(str(self.profile), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as stream:
            json.dump(dict(self.binding, v=2, instance_id="test-instance", actor_id="owner",
                           db_path=str(self.path.resolve())), stream)

    def records(self):
        with sqlite3.connect(str(self.path)) as db:
            # Topics, messages, deliveries, participants and summaries are compared on the columns every
            # version has: version 11 adds where each topic stands, version 12 when each message was sent,
            # version 18 each delivery's topic (copied from its message), version 21 each responsibility
            # note's revision, and version 24 the latest message by someone else, worked out from the messages.
            columns = {"topics": "id,workspace_id,title,creator_id,version",
                       "topic_summaries": "topic_id,message_count,latest_message_id",
                       "deliveries": "seq,id,message_id,recipient_id,group_id,state",
                       "topic_participants": "topic_id,actor_id,active,epoch,responsibility",
                       "messages": "seq,id,topic_id,author_id,body,attachments,quotes,addressees,reply_to,exchange_id,operation_id",
                       "operations": "actor_id,id,fingerprint,kind,outcome"}
            return {table: db.execute("SELECT " + columns.get(table, "*") + " FROM " + table + " ORDER BY rowid").fetchall()
                    for table in TABLES}

    def metadata(self):
        return dict(self.sql("SELECT key,value FROM metadata"))

    def unchanged(self):
        return self.path.read_bytes(), self.records()

    def prepare_historical_records(self):
        """Optional current command writers used before the declared historical fixture is frozen."""

    def upgrade(self):
        return migrate(self.path, "test-instance", self.binding)

    def boundary_version(self):
        """The real adjacent successor of this fixture's declared predecessor."""
        return next(after for before, after, _, _, _ in migrations.STEPS if before == self.VERSION)

    def upgrade_boundary(self):
        # Physical down/up checks exercise this historical step, not every
        # later feature's irreversible records. Full-head compatibility keeps
        # using upgrade() and preserves the later records it creates.
        return migrate(self.path, "test-instance", self.binding, self.boundary_version())

    def migrate_command(self):
        return self.admin("migrate", "--db", str(self.path), "--instance", "test-instance", "--binding", str(self.profile))

    def admin(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        code = admin.main(list(argv), stdout=out, stderr=err)
        return code, json.loads(out.getvalue()) if out.getvalue() else None, err.getvalue()

    def test_reads_and_opening_never_migrate(self):
        before = self.unchanged()
        with self.assertRaises(StoreError):
            Store(self.path, "test-instance", expected_binding=self.binding)
        self.assertEqual(self.store.view("owner", "workspace", {"workspace_id": "w1"})["error"]["code"], "SCHEMA_MISMATCH")
        self.assertEqual(self.command("workspace.create", {"id": "w2", "title": "After"})["error"]["code"], "SCHEMA_MISMATCH")
        self.assertEqual(self.unchanged(), before)

    def test_a_version_mismatch_names_both_versions_and_the_command(self):
        from aim_next import cli, serve
        with self.assertRaises(store_module.StoreOpenError) as raised:
            Store(self.path, "test-instance", expected_binding=self.binding)
        self.assertEqual(raised.exception.code, "SCHEMA_MISMATCH")
        for text in ("version 8", "version " + SCHEMA_VERSION, "aim-next-admin migrate"):
            self.assertIn(text, str(raised.exception))
        out, err = io.StringIO(), io.StringIO()
        self.assertEqual(cli.main(["--profile", str(self.profile), "binding"], stdout=out, stderr=err), 2)
        error = json.loads(out.getvalue())["error"]
        self.assertEqual(error["code"], "SCHEMA_MISMATCH")
        self.assertIn("aim-next-admin migrate", error["message"])
        with mock.patch("sys.stderr", new_callable=io.StringIO) as stderr:
            self.assertEqual(serve.main(["--profile", str(self.profile), "--port", "0"]), 2)
        self.assertIn("SCHEMA_MISMATCH: This database is at schema version 8", stderr.getvalue())
        # A sound version with damaged commit identity keeps the plain refusal.
        self.upgrade()
        self.sql("UPDATE metadata SET value='x' WHERE key='commit_seq'")
        with self.assertRaises(store_module.StoreOpenError) as raised:
            Store(self.path, "test-instance", expected_binding=self.binding)
        self.assertEqual(raised.exception.code, "SCHEMA_MISMATCH")
        self.assertNotIn("aim-next-admin migrate", str(raised.exception))

    def test_a_database_newer_than_this_code_names_the_code_and_never_moves(self):
        from aim_next import cli
        self.upgrade()
        newer = str(int(SCHEMA_VERSION) + 1)
        self.sql("UPDATE metadata SET value=? WHERE key='schema_version'", (newer,))
        before = self.unchanged()
        with self.assertRaises(store_module.StoreOpenError) as raised:
            Store(self.path, "test-instance", expected_binding=self.binding)
        self.assertEqual(raised.exception.code, "SCHEMA_MISMATCH")
        for text in (f"version {newer}", f"version {SCHEMA_VERSION}", f"run code that reads version {newer}"):
            self.assertIn(text, str(raised.exception))
        self.assertNotIn("aim-next-admin migrate", str(raised.exception))
        out, err = io.StringIO(), io.StringIO()
        self.assertEqual(cli.main(["--profile", str(self.profile), "binding"], stdout=out, stderr=err), 2)
        self.assertIn(f"run code that reads version {newer}", json.loads(out.getvalue())["error"]["message"])
        # An agent's own commands carry the same advice, as text and as JSON.
        for verb in ("outcomes", "inbox"):
            out, err = io.StringIO(), io.StringIO()
            self.assertEqual(cli.main(["--profile", str(self.profile), verb], stdout=out, stderr=err), 2)
            self.assertIn(f"run code that reads version {newer}", out.getvalue() + err.getvalue())
            out, err = io.StringIO(), io.StringIO()
            self.assertEqual(cli.main(["--profile", str(self.profile), "--json", verb], stdout=out, stderr=err), 2)
            error = [json.loads(line) for line in out.getvalue().splitlines() if line.strip()][-1]["error"]
            self.assertEqual(error["code"], "SCHEMA_MISMATCH")
            self.assertIn(f"run code that reads version {newer}", error["message"])
        # Following migrate anyway, from this code, moves nothing.
        with self.assertRaises(MigrationError) as refused:
            migrate(self.path, "test-instance", self.binding)
        self.assertEqual(refused.exception.code, "SCHEMA_UNSUPPORTED")
        self.assertEqual(self.unchanged(), before)

    def test_a_missing_or_malformed_version_is_unsupported_not_newer(self):
        self.upgrade()
        # Not ASCII digits, padded, fractional, ten digits, binary.
        for value in (None, "-1", "", " 99", "099", "9.5", "1" * 10, b"99", "\u0669\u0669", "\uff19\uff19", "\u00b2"):
            with self.subTest(value=value):
                if value is None:
                    self.sql("DELETE FROM metadata WHERE key='schema_version'")
                else:
                    db = sqlite3.connect(str(self.path))
                    with db:
                        db.execute("INSERT OR REPLACE INTO metadata(key,value) VALUES('schema_version',?)", (value,))
                    db.close()
                with self.assertRaises(store_module.StoreOpenError) as raised:
                    Store(self.path, "test-instance", expected_binding=self.binding)
                self.assertEqual(raised.exception.code, "SCHEMA_MISMATCH")
                self.assertIn("unsupported; no automatic migration was attempted", str(raised.exception))
                self.assertNotIn("run code that reads", str(raised.exception))
                self.assertNotIn("aim-next-admin migrate", str(raised.exception))
        # An older version this code cannot upgrade is damage too, not newer
        # code; "7" sorts above "10" as text, so the comparison is numeric.
        for value in ("1", "7"):
            with self.subTest(value=value):
                self.sql("UPDATE metadata SET value='%s' WHERE key='schema_version'" % value)
                with self.assertRaises(store_module.StoreOpenError) as raised:
                    Store(self.path, "test-instance", expected_binding=self.binding)
                self.assertIn("unsupported; no automatic migration was attempted", str(raised.exception))
        # Nine digits is the longest version read as newer code.
        longest_version = "9" * 9
        self.sql("UPDATE metadata SET value=? WHERE key='schema_version'", (longest_version,))
        with self.assertRaises(store_module.StoreOpenError) as raised:
            Store(self.path, "test-instance", expected_binding=self.binding)
        self.assertIn("run code that reads version 999999999", str(raised.exception))

    def test_damaged_commit_identity_is_unsupported_at_any_version_and_migrate_never_moves_it(self):
        # At an upgradable version: no migrate advice, and migrate refuses
        # rather than restart the sequence.
        self.sql("UPDATE metadata SET value='garbage' WHERE key='commit_seq'")
        before = self.unchanged()
        with self.assertRaises(store_module.StoreOpenError) as raised:
            Store(self.path, "test-instance", expected_binding=self.binding)
        self.assertIn("unsupported; no automatic migration was attempted", str(raised.exception))
        self.assertNotIn("aim-next-admin migrate", str(raised.exception))
        with self.assertRaises(MigrationError) as refused:
            migrate(self.path, "test-instance", self.binding)
        self.assertEqual(refused.exception.code, "SCHEMA_UNSUPPORTED")
        self.assertEqual(self.unchanged(), before)
        # At this code's own version too: migrate refuses rather than report nothing to do.
        self.sql("UPDATE metadata SET value='5' WHERE key='commit_seq'")
        self.upgrade()
        self.sql("UPDATE metadata SET value='garbage' WHERE key='commit_seq'")
        before = self.unchanged()
        with self.assertRaises(MigrationError) as refused:
            migrate(self.path, "test-instance", self.binding)
        self.assertEqual(refused.exception.code, "SCHEMA_UNSUPPORTED")
        self.assertEqual(self.unchanged(), before)
        # A damaged commit_id alone is damage as well, and migrate never replaces it.
        self.sql("UPDATE metadata SET value='5' WHERE key='commit_seq'")
        self.sql("UPDATE metadata SET value='garbage' WHERE key='commit_id'")
        self.sql("UPDATE metadata SET value=? WHERE key='schema_version'", (SCHEMA_8_VERSION,))
        before = self.unchanged()
        with self.assertRaises(MigrationError) as refused:
            migrate(self.path, "test-instance", self.binding)
        self.assertEqual(refused.exception.code, "SCHEMA_UNSUPPORTED")
        self.assertEqual(self.unchanged(), before)

    def test_one_database_gets_one_remedy_from_the_store_and_from_migrate(self):
        newer = str(int(SCHEMA_VERSION) + 1)
        def remedies():
            with self.assertRaises(store_module.StoreOpenError) as opened:
                Store(self.path, "test-instance", expected_binding=self.binding)
            with self.assertRaises(MigrationError) as moved:
                migrate(self.path, "test-instance", self.binding)
            return str(opened.exception), moved.exception.code, str(moved.exception)
        # A database this code is too old for is told so first, even when its
        # identity is laid out in a way this code does not know.
        self.sql("UPDATE metadata SET value=? WHERE key='schema_version'", (newer,))
        self.sql("DELETE FROM metadata WHERE key='commit_id'")
        self.sql("UPDATE metadata SET value='e2' WHERE key='authority_epoch'")
        opened, code, moved = remedies()
        self.assertIn("run code that reads version %s" % newer, opened)
        self.assertEqual(code, "SCHEMA_UNSUPPORTED")
        self.assertIn("run code that reads version %s" % newer, moved)
        # Damage comes before a changed binding in both: recovery cannot carry it either.
        self.sql("UPDATE metadata SET value=? WHERE key='schema_version'", (SCHEMA_8_VERSION,))
        opened, code, moved = remedies()
        self.assertIn("unsupported; no automatic migration was attempted", opened)
        self.assertEqual(code, "SCHEMA_UNSUPPORTED")
        self.assertIn("commit identity is damaged", moved)

    def test_upgrade_keeps_every_record_and_fences_old_versions(self):
        before, metadata = self.records(), self.metadata()
        self.assertGreater(len(before["messages"]), 0)
        self.assertGreater(len(before["operations"]), 0)
        result = self.upgrade()
        self.assertEqual(result, {"instance_id": "test-instance", "from_version": "8", "schema_version": SCHEMA_VERSION, "migrated": True})
        after = self.records()
        moved = self.metadata()
        self.assertEqual(moved["schema_version"], SCHEMA_VERSION)
        self.assertEqual(int(moved["commit_seq"]), int(metadata["commit_seq"]) + 1)
        self.assertNotEqual(moved["commit_id"], metadata["commit_id"])
        for key in ("instance_id", "authority_id", "authority_path", "authority_epoch"):
            self.assertEqual(moved[key], metadata[key])
        self.assertEqual({k: v for k, v in after.items() if k != "metadata"}, {k: v for k, v in before.items() if k != "metadata"})
        self.assertEqual(self.sql("SELECT recorded_ms FROM operations ORDER BY rowid"),
                         [(None,)] * len(before["operations"]))
        fresh = Path(self.temp.name) / "fresh"
        fresh.mkdir()
        fixtures.initialize(fresh / "fresh.sqlite3", "fresh", [{"id": "owner"}], authority_path=fresh.resolve() / "control" / "a.json")
        self.assertEqual(schema(self.path), schema(fresh / "fresh.sqlite3"))
        # The ordinary store opens the upgraded instance, reads old records and starts openings.
        store = Store(self.path, "test-instance", expected_binding=self.binding)
        self.assertEqual(store.view("agent-b", "topic", {"topic_id": "t1"})["topic"]["id"], "t1")
        self.store = store
        saved = self.command("opening.save", {"workspace_id": "w1", "topic_id": "t-after", "title": "After upgrade",
                                              "participants": ["agent-a"], "body": "New", "attachments": []},
                             {"opening_id": "o1"}, {"opening_revision": 0})
        self.assertEqual(saved["status"], "committed", saved)
        published = self.command("opening.publish", {}, {"opening_id": "o1"}, {"opening_revision": 1})
        self.assertEqual(published["status"], "committed", published)
        self.assertEqual(self.sql("SELECT count(*) FROM messages"), [(len(before["messages"]) + 1,)])

    def test_backup_and_recovery_validation_accept_only_the_current_version(self):
        with self.assertRaises(recovery_io.RecoveryError) as raised:
            recovery_io.read_metadata(self.path)
        self.assertEqual(raised.exception.code, "CANDIDATE_INVALID")
        self.upgrade()
        self.assertEqual(recovery_io.read_metadata(self.path)["schema_version"], SCHEMA_VERSION)

    def test_rerun_at_the_current_version_changes_nothing(self):
        self.upgrade()
        before = self.unchanged()
        self.assertEqual(self.upgrade(), {"instance_id": "test-instance", "from_version": SCHEMA_VERSION, "schema_version": SCHEMA_VERSION, "migrated": False})
        self.assertEqual(self.unchanged(), before)

    def test_unknown_and_newer_versions_refuse(self):
        for version in ("7", str(int(SCHEMA_VERSION) + 1), "", "8 "):
            with self.subTest(version=version):
                self.sql("UPDATE metadata SET value=? WHERE key='schema_version'", (version,))
                before = self.unchanged()
                with self.assertRaises(MigrationError) as raised:
                    self.upgrade()
                self.assertEqual(raised.exception.code, "SCHEMA_UNSUPPORTED")
                self.assertEqual(self.unchanged(), before)

    def test_refuses_while_the_runner_guard_is_held(self):
        before = self.unchanged()
        with Authority(self.path.resolve(), "test-instance", self.binding).runner_guard("runner"):
            with self.assertRaises(MigrationError) as raised:
                self.upgrade()
            self.assertEqual(raised.exception.code, "RUNNER_GUARD_HELD")
            code, result, _ = self.admin("migrate", "--db", str(self.path), "--instance", "test-instance",
                                         "--binding", str(self.profile))
            self.assertEqual((code, result["error"]["code"], result["error"]["retryable"]), (2, "RUNNER_GUARD_HELD", False))
        self.assertEqual(self.unchanged(), before)
        self.assertTrue(self.upgrade()["migrated"])

    def test_wrong_instance_or_binding_refuses(self):
        before = self.unchanged()
        self.sql("UPDATE metadata SET value='other' WHERE key='instance_id'")
        changed = self.unchanged()
        with self.assertRaises(AuthorityError):
            migrate(self.path, "other", self.binding)
        with self.assertRaises(MigrationError) as raised:
            self.upgrade()
        self.assertEqual(raised.exception.code, "INSTANCE_MISMATCH")
        self.assertEqual(self.unchanged(), changed)
        self.sql("UPDATE metadata SET value='test-instance' WHERE key='instance_id'")
        self.assertEqual(self.unchanged()[1], before[1])
        with self.assertRaises(AuthorityError):
            migrate(self.path, "test-instance", dict(self.binding, authority_epoch="e-other"))
        self.assertEqual(self.metadata()["schema_version"], "8")

    def test_a_failure_mid_upgrade_commits_nothing(self):
        before = self.unchanged()
        failing = (("8", "9", migrations.OPENING_SCHEMA + ["CREATE TABLE openings (id TEXT)"]) + migrations.STEPS[0][3:],) + migrations.STEPS[1:]
        with mock.patch.object(migrations, "STEPS", failing):
            with self.assertRaises(MigrationError) as raised:
                self.upgrade()
        self.assertEqual(raised.exception.code, "MIGRATION_FAILED")
        self.assertEqual(self.unchanged(), before)
        # A Core check that fails before the commit is a failure that changed nothing, not an unconfirmed one.
        with mock.patch.object(Store, "_advance_commit_seq", side_effect=StoreError("commit identity unavailable")):
            with self.assertRaises(MigrationError) as raised:
                self.upgrade()
            self.assertEqual(raised.exception.code, "MIGRATION_FAILED")
            code, result, _ = self.migrate_command()
            self.assertEqual((code, result["error"]["code"], result["error"]["retryable"]), (2, "MIGRATION_FAILED", False))
        self.assertEqual(self.unchanged(), before)
        self.assertNotIn("openings", "".join(schema(self.path)))
        self.assertTrue(self.upgrade()["migrated"])

    def test_a_commit_error_after_the_commit_point_is_unconfirmed(self):
        connect = store_module._connect

        class LandsThenFails:
            # SQLite can fail the directory sync after deleting the journal, its commit point.
            def __init__(self, db):
                self.db = db

            def __getattr__(self, name):
                return getattr(self.db, name)

            def commit(self):
                self.db.commit()
                raise sqlite3.OperationalError("disk I/O error")

        def landing(path, *args, **kwargs):
            db, actual = connect(path, *args, **kwargs)
            return LandsThenFails(db), actual
        with mock.patch.object(store_module, "_connect", landing):
            code, result, _ = self.migrate_command()
        self.assertEqual((code, result["ok"], result["error"]["code"], result["error"]["retryable"]), (1, False, "UNCONFIRMED", False))
        self.assertNotIn("nothing was changed", result["error"]["message"])
        self.assertEqual(self.metadata()["schema_version"], SCHEMA_VERSION)
        code, result, _ = self.migrate_command()
        self.assertEqual((code, result["migrated"]), (0, False), "running migrate again reports the landed upgrade")

    def test_busy_refusals_are_retryable_and_change_nothing(self):
        before = self.unchanged()
        writer = sqlite3.connect(str(self.path), isolation_level=None)
        try:
            writer.execute("BEGIN IMMEDIATE")
            code, result, _ = self.migrate_command()
            self.assertEqual((code, result["error"]["code"], result["error"]["retryable"]), (75, "DATABASE_BUSY", True))
        finally:
            writer.close()
        self.assertEqual(self.unchanged(), before)
        # A recovery activation or cutover holds the authority lock exclusively.
        fd = os.open(str(Authority(self.path.resolve(), "test-instance", self.binding).path) + ".lock", os.O_RDWR)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            code, result, _ = self.migrate_command()
            self.assertEqual((code, result["error"]["code"], result["error"]["retryable"]), (75, "AUTHORITY_BUSY", True))
        finally:
            os.close(fd)
        self.assertEqual(self.unchanged(), before)
        self.assertEqual(self.migrate_command()[0], 0)

    def test_step_back_restores_version_8_while_no_opening_exists(self):
        self.upgrade_boundary()
        upgraded, records = self.metadata(), self.records()
        result = migrate(self.path, "test-instance", self.binding, SCHEMA_8_VERSION)
        self.assertEqual(result, {"instance_id": "test-instance", "from_version": self.boundary_version(), "schema_version": "8", "migrated": True})
        self.assertEqual(schema(self.path), frozen(SCHEMA_8))
        moved = self.metadata()
        self.assertEqual(moved["schema_version"], "8")
        # The commit lineage moves forward: a stale v8 copy can never pass as this instance.
        self.assertEqual(int(moved["commit_seq"]), int(upgraded["commit_seq"]) + 1)
        self.assertNotEqual(moved["commit_id"], upgraded["commit_id"])
        for key in ("instance_id", "authority_id", "authority_path", "authority_epoch"):
            self.assertEqual(moved[key], upgraded[key])
        self.assertEqual({k: v for k, v in self.records().items() if k != "metadata"},
                         {k: v for k, v in records.items() if k != "metadata"})
        # Current code is fenced again, and the step is repeatable.
        with self.assertRaises(StoreError):
            Store(self.path, "test-instance", expected_binding=self.binding)
        before = self.unchanged()
        self.assertFalse(migrate(self.path, "test-instance", self.binding, SCHEMA_8_VERSION)["migrated"])
        self.assertEqual(self.unchanged(), before)
        self.assertTrue(self.upgrade_boundary()["migrated"])
        self.assertEqual(int(self.metadata()["commit_seq"]), int(moved["commit_seq"]) + 1)

    def test_current_upgrade_keeps_populated_dossier_order_and_refuses_the_older_chain(self):
        self.upgrade()
        self.assertEqual(self.metadata()["schema_version"], SCHEMA_VERSION)
        self.assertGreater(self.sql("SELECT count(*) FROM dossier_order")[0][0], 0,
                           "the real 48-to-49 backfill keeps the existing readers' order")
        before = self.unchanged(), everything(self.path)
        with self.assertRaises(MigrationError) as refused:
            migrate(self.path, "test-instance", self.binding, SCHEMA_48_VERSION)
        self.assertEqual(refused.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual((self.unchanged(), everything(self.path)), before,
                         "the refusal keeps every occupied row and the complete database unchanged")

    def test_step_back_refuses_while_any_opening_exists(self):
        self.upgrade()
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)
        saved = self.command("opening.save", {"workspace_id": "w1", "topic_id": "t-kept", "title": "Kept",
                                              "participants": ["agent-a"], "body": "Words", "attachments": []},
                             {"opening_id": "o1"}, {"opening_revision": 0})
        self.assertEqual(saved["status"], "committed", saved)
        for state in ("open", "published", "discarded"):
            with self.subTest(state=state):
                self.sql("UPDATE openings SET state=?", (state,))
                before = self.unchanged()
                with self.assertRaises(MigrationError) as raised:
                    migrate(self.path, "test-instance", self.binding, SCHEMA_8_VERSION)
                self.assertEqual(raised.exception.code, "RECORDS_WOULD_BE_LOST")
                code, result, _ = self.admin("migrate", "--db", str(self.path), "--instance", "test-instance",
                                             "--binding", str(self.profile), "--to", "8")
                self.assertEqual((code, result["error"]["code"]), (2, "RECORDS_WOULD_BE_LOST"))
                self.assertEqual(self.unchanged(), before)

    def test_step_back_is_fenced_like_an_upgrade(self):
        self.upgrade_boundary()
        before = self.unchanged()
        with Authority(self.path.resolve(), "test-instance", self.binding).runner_guard("runner"):
            with self.assertRaises(MigrationError) as raised:
                migrate(self.path, "test-instance", self.binding, SCHEMA_8_VERSION)
            self.assertEqual(raised.exception.code, "RUNNER_GUARD_HELD")
        writer = sqlite3.connect(str(self.path), isolation_level=None)
        try:
            writer.execute("BEGIN IMMEDIATE")
            with self.assertRaises(MigrationError) as raised:
                migrate(self.path, "test-instance", self.binding, SCHEMA_8_VERSION)
            self.assertEqual(raised.exception.code, "DATABASE_BUSY")
        finally:
            writer.close()
        for target in ("7", str(int(SCHEMA_VERSION) + 1), "", "8 "):
            with self.subTest(target=target):
                with self.assertRaises(MigrationError) as raised:
                    migrate(self.path, "test-instance", self.binding, target)
                self.assertEqual(raised.exception.code, "SCHEMA_UNSUPPORTED")
        self.assertEqual(self.unchanged(), before)
        code, result, _ = self.admin("migrate", "--db", str(self.path), "--instance", "test-instance",
                                     "--binding", str(self.profile), "--to", "8")
        self.assertEqual((code, result["ok"], result["schema_version"], result["migrated"]), (0, True, "8", True))

    def test_admin_migrates_then_registers_an_actor(self):
        code, result, _ = self.admin("migrate", "--db", str(self.path), "--instance", "other", "--binding", str(self.profile))
        self.assertEqual((code, result["error"]["code"]), (2, "BINDING_MISMATCH"))
        code, result, _ = self.admin("add-actor", "--profile", str(self.profile), "--id", "new", "--kind", "agent", "--name", "N")
        self.assertEqual(code, 2)
        self.assertEqual(self.metadata()["schema_version"], "8")
        code, result, _ = self.admin("migrate", "--db", str(self.path), "--instance", "test-instance", "--binding", str(self.profile))
        self.assertEqual((code, result["ok"], result["migrated"], result["schema_version"]), (0, True, True, SCHEMA_VERSION))
        code, result, _ = self.admin("migrate", "--db", str(self.path), "--instance", "test-instance", "--binding", str(self.profile))
        self.assertEqual((code, result["migrated"]), (0, False))
        sequence = int(self.metadata()["commit_seq"])
        code, result, _ = self.admin("add-actor", "--profile", str(self.profile), "--id", "new-agent", "--kind", "agent",
                                     "--name", "New agent")
        self.assertEqual((code, result["actor"]), (0, {"id": "new-agent", "kind": "agent", "name": "New agent", "enabled": True}))
        self.assertEqual(self.sql("SELECT kind,name,enabled FROM actors WHERE id='new-agent'"), [("agent", "New agent", 1)])
        self.assertEqual(int(self.metadata()["commit_seq"]), sequence + 1)
        before = self.unchanged()
        for argv, expected in ((("--id", "new-agent", "--kind", "human", "--name", "Again"), "ACTOR_EXISTS"),
                               (("--id", "owner", "--kind", "agent", "--name", "Owner"), "ACTOR_EXISTS"),
                               (("--id", "robot", "--kind", "robot", "--name", "Robot"), "INVALID_ARGUMENT"),
                               (("--id", "blank", "--kind", "agent", "--name", " "), "INVALID_ARGUMENT")):
            with self.subTest(argv=argv):
                code, result, _ = self.admin("add-actor", "--profile", str(self.profile), *argv)
                self.assertEqual((code, result["error"]["code"]), (2, expected))
        self.assertEqual(self.unchanged(), before)
        # A registered actor can be bound with the ordinary profile writer.
        self.store = load_profile(str(self.profile)).store()
        added = self.command("workspace.create", {"id": "w-new", "title": "Theirs"}, actor="new-agent")
        self.assertEqual(added["status"], "committed", added)
        code, _, err = self.admin("migrate", "--db", "relative.sqlite3", "--instance", "x", "--binding", str(self.profile))
        self.assertEqual(code, 2)
        self.assertIn("usage", err)
        code, _, err = self.admin("vacuum")
        self.assertEqual(code, 2)


def everything(path):
    """Every pre-48 retained record, excluding later derived projections and the additive writer table.

    Writer history has its own check in test_cover_refresh.py and search
    reconstruction in test_search.py."""
    derived = {"topic_position_clock", "cover_writers", "dossier_order", "directed_deliveries", "search_documents",
               "search_fts", "search_fts_config", "search_fts_data", "search_fts_docsize", "search_fts_idx"}
    with sqlite3.connect(str(path)) as db:
        tables = [row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
        rows = {}
        for table in tables:
            if table == "metadata" or table in derived:
                continue
            columns = [row[1] for row in db.execute("PRAGMA table_info(" + table + ")")
                       if row[1] != "list_position" and (table, row[1]) != ("operations", "recorded_ms")]
            rows[table] = sorted(db.execute("SELECT " + ",".join(columns) + " FROM " + table).fetchall(), key=repr)
        return rows


def current_legacy_rows(path):
    """Check the head's additive defaults, then compare pre-49 retained rows.

    These fixtures contain no post-48 acts. Derived release links must match
    every older release/item; the other later tables must be empty, not
    silently omitted; every widened old row must have the declared new defaults.
    The current schema is still checked against a freshly initialized instance.
    No record is changed or removed by this observation.
    """
    rows = everything(path)
    for table in ("cover_waiting", "memory_star_acts", "dossier_moves", "dossier_move_members",
                  "ask_cover_links", "message_withdrawals", "refresh_requests", "question_closures",
                  "answer_receipts", "message_removals", "message_first_exposures", "message_quote_sources",
                  "outcome_color_choices", "pipeline_piece_freezes", "rail_dimming",
                  "hosted_seats", "hosted_seat_events", "workspace_links", "memory_transfer_acts",
                  "schedule_definitions", "schedule_revisions", "schedule_runs", "tag_names", "target_tags",
                  "attachment_removals", "attachment_sources", "resource_tags", "agent_prompt_versions", "retirements",
                  "agent_role_versions", "delegation_grants", "person_passkeys",
                  "person_setup_links", "person_sessions", "person_challenges", "message_exchanges",
                  "health_post_answers", "message_emoji_reactions", "message_designs",
                  "topic_folders", "folder_entries",
                  "knowledge_facts", "knowledge_sources", "knowledge_links", "knowledge_uses", "knowledge_history",
                  "knowledge_pages", "knowledge_wikis", "knowledge_wiki_pages", "knowledge_fields",
                  "knowledge_reading_modes", "wiki_reads", "knowledge_page_views", "page_links",
                  "message_data_subjects"):
        assert rows.pop(table) == [], "no post-48 act in this fixture: " + table
    assert rows.pop("message_links") == [], "the old messages in these fixtures share no indexed links"
    assert rows.pop("message_links_v2") == [], "the old messages in these fixtures share no web links"
    with sqlite3.connect(str(path)) as db:
        release_items = db.execute("SELECT number,items FROM releases").fetchall()
        expected_carriers = db.execute("SELECT s.media_id,m.topic_id,m.id FROM attachment_sources s "
                                       "JOIN messages m ON m.id=s.source_id WHERE s.source_kind='message'").fetchall()
        expected_directed = db.execute(
            "SELECT count(*) FROM deliveries d JOIN delivery_groups g ON g.id=d.group_id "
            "JOIN actors a ON a.id=g.recipient_id "
            "WHERE g.kind='subscription' AND a.kind='human' AND d.message_id IS NOT NULL").fetchone()[0]
        total_directed, valid_directed = db.execute(
            "SELECT count(*), count(CASE WHEN unjoined_for_reader IN (0,1) THEN 1 END) FROM directed_deliveries"
        ).fetchone()
    assert (total_directed, valid_directed) == (expected_directed, expected_directed), \
        "every human subscription message delivery has a 0/1 derived directed score"
    assert rows.pop("message_file_carriers") == sorted(expected_carriers, key=repr), \
        "every original message attachment has its exact topic carrier"
    expected_links = {(item, number) for number, items in release_items for item in json.loads(items)}
    assert rows.pop("source_cover_releases") == sorted(expected_links, key=repr), \
        "every old release/item has its exact derived source-cover link"
    for source, agent, message, kind, owner, deadline, _, _ in rows.pop("health_watches"):
        assert kind == "owner_post" and source == message and owner is not None, \
            (source, agent, deadline, "legacy watcher rows are derived from public posts")
    maximum = max((row[0] for row in rows["messages"]), default=0)
    assert rows.pop("message_removal_horizon") == [(maximum,)], "removal backfill retains the last old message"
    for row in rows["deliveries"]:
        assert row[-4:] == (None, None, None, None), "old deliveries have no later delivery metadata"
    rows["deliveries"] = [row[:-4] for row in rows["deliveries"]]
    for row in rows["memory_revisions"]:
        assert row[-1] == 0, "every old Notebook revision remains undeleted"
    rows["memory_revisions"] = [row[:-1] for row in rows["memory_revisions"]]
    for table in ('messages', 'operations', 'pipeline_events', 'pipeline_stage_entries'):
        assert all(row[-1] is None for row in rows[table]), 'old acts retain their original author'
        rows[table] = [row[:-1] for row in rows[table]]
    return rows


def horizon_taken(upgraded, stored):
    """Takes the session step's horizon out of an upgraded store's rows: the one row a step up writes, the last
    message sequence the older version had (0 with none), so every agent reader of those messages counts as handed
    them (docs/message-edit.md, "What counts as handed"). The invitations' step after it adds a table, and no row for
    records that hold no invitation; the ends' step adds a table and no row, since every outcome is open; and the
    tools' step's tables are taken by tools_taken."""
    sequences = [row[0] for row in stored.get("messages", [])]
    assert upgraded.pop("message_edit_horizon") == [(max(sequences, default=0),)], "the horizon is the last message"
    assert upgraded.pop("agent_invitations") == [], "no invitation is on these records, so none is filled in"
    assert upgraded.pop("outcome_ends") == [], "no outcome had ended before the ends' step"
    return tools_taken(upgraded)


def tools_taken(upgraded):
    """Takes the tools' step's tables out of an upgraded store's rows: it adds them, and fills none."""
    for table in TOOL_TABLES:
        assert upgraded.pop(table) == [], "the tools' step adds %s empty" % table
    return upgraded


def fresh_schema(directory, *, version=None):
    fresh = Path(directory) / "fresh"
    fresh.mkdir(exist_ok=True)
    path = fresh / "fresh.sqlite3"
    result = fixtures.initialize(path, "fresh", [{"id": "owner"}], authority_path=fresh.resolve() / "control" / "a.json")
    if version is not None:
        migrate(path, "fresh", result["binding"], version)
    return schema(path)


# Release 19 stores schema 17; release 20 takes it to SCHEMA_VERSION through
# every step in between, each with its own frozen layout.
RELEASE_20_LADDER = (("17", SCHEMA_17), ("18", SCHEMA_18), ("19", SCHEMA_19), ("20", SCHEMA_20),
                     ("21", SCHEMA_21), ("22", SCHEMA_22), ("23", SCHEMA_23), ("24", SCHEMA_24),
                     ("25", SCHEMA_25), ("26", SCHEMA_26), ("27", SCHEMA_27), (BEFORE_PIPELINE, SCHEMA_BEFORE_PIPELINE),
                     (BEFORE_CHECKS, SCHEMA_BEFORE_CHECKS),
                     (BEFORE_SETTLE, SCHEMA_BEFORE_SETTLE),
                     (BEFORE_HEALTH, SCHEMA_BEFORE_HEALTH),
                     (BEFORE_REACTIONS, SCHEMA_BEFORE_REACTIONS),
                     (BEFORE_ORDER, SCHEMA_BEFORE_ORDER),
                     (BEFORE_STACKS, SCHEMA_BEFORE_STACKS),
                     (BEFORE_BLOCKS, SCHEMA_BEFORE_BLOCKS),
                     (BEFORE_FOLD, SCHEMA_BEFORE_FOLD), ("37", SCHEMA_37),
                     (BEFORE_DRAFT, SCHEMA_BEFORE_DRAFT), (BEFORE_EDIT, SCHEMA_BEFORE_EDIT),
                     (BEFORE_SESSION, SCHEMA_BEFORE_SESSION), (BEFORE_JUDGMENT, SCHEMA_BEFORE_JUDGMENT),
                     (BEFORE_INVITES, SCHEMA_BEFORE_INVITES), (BEFORE_TOOLS, SCHEMA_BEFORE_TOOLS), (BEFORE_ENDS, SCHEMA_BEFORE_ENDS),
                     (BEFORE_COVERS, SCHEMA_BEFORE_COVERS), ("46", SCHEMA_46), ("47", SCHEMA_47), ("48", SCHEMA_48))


class LiveShapedFixture:
    """Builds a disposable release-19-shaped store for the chain cases."""

    def setUp(self):
        # Historical migration fixtures exercise their own records. Item 731's
        # publication/rank migration is independently checked in test_dossier_order.
        patcher = mock.patch('aim_next.dossier_order.published')
        patcher.start()
        self.addCleanup(patcher.stop)
        fixtures.StoreCase.setUp(self)
        self.write_like_the_live_instance()
        # The layout release 19 wrote, with its reply horizons worked out the way release 19 works them.
        step_back_by_hand(self.path, "17")
        with sqlite3.connect(str(self.path)) as db:
            db.execute("DELETE FROM reply_horizons")
            for statement in conversation.UNANSWERED_BACKFILL:
                db.execute(statement)
            # Release 19 queued a message between others to the person pending like any other, so
            # what they have not read through of those is pending still, and counted.
            between = [row for row in db.execute(
                "SELECT d.id,m.topic_id,m.seq,m.sent_ms FROM deliveries d CROSS JOIN messages m ON m.id=d.message_id "
                "WHERE d.recipient_id='owner' AND m.addressees<>'[]' "
                "AND NOT EXISTS (SELECT 1 FROM delivery_reasons r WHERE r.delivery_id=d.id AND r.reason='addressed') "
                "AND NOT EXISTS (SELECT 1 FROM messages p WHERE p.id=m.reply_to AND p.author_id='owner')")]
            self.between = {key for key, topic, seq, _ in between if seq > self.through.get(topic, 0)}
            db.executemany("UPDATE deliveries SET state='pending' WHERE id=?", [(key,) for key in self.between])
            db.execute("UPDATE delivery_groups SET pending_count=(SELECT count(*) FROM deliveries d WHERE d.group_id=delivery_groups.id AND d.state='pending'),"
                       "first_pending_seq=(SELECT min(d.seq) FROM deliveries d WHERE d.group_id=delivery_groups.id AND d.state='pending') "
                       "WHERE recipient_id='owner' AND active=1")
            db.execute("UPDATE recipient_schedule SET pending_count=(SELECT sum(pending_count) FROM delivery_groups WHERE recipient_id='owner' AND active=1),"
                       "next_due_ms=coalesce(next_due_ms,?) WHERE recipient_id='owner'", (min(sent for *_, sent in between),))
        self.assertEqual(schema(self.path), frozen(SCHEMA_17))
        # The fixture is kept aside as it is; the check migrates a copy of it, put into the
        # instance's own bound file, since the binding names that file.
        self.fixture = self.path.with_name("live-shaped-17.sqlite3")
        with sqlite3.connect(str(self.path)) as instance, sqlite3.connect(str(self.fixture)) as kept:
            instance.backup(kept)
        with sqlite3.connect(str(self.fixture)) as kept, sqlite3.connect(str(self.path)) as instance:
            kept.backup(instance)
        self.fixture_bytes = self.fixture.read_bytes()

    def committed(self, receipt):
        self.assertEqual(receipt["status"], "committed", receipt)
        return receipt.get("result")

    def settled(self, rows):
        """rows (from records or everything) as version 25 leaves them: the person's deliveries between others
        settled, and the person's counters, which are worked out again, left to counted() to check."""
        def row(table, values):
            if table == "deliveries" and values[1] in self.between:
                return tuple("acknowledged" if value == "pending" else value for value in values)
            return values
        mine = {"delivery_groups": 1, "recipient_schedule": 0}
        return {table: [row(table, values) for values in kept if table not in mine or values[mine[table]] != "owner"]
                for table, kept in rows.items()}

    def counted(self):
        """Every live group and schedule counts exactly its pending rows."""
        self.assertEqual(self.sql("SELECT g.id FROM delivery_groups g WHERE g.active=1 AND (g.pending_count<>(SELECT count(*) FROM deliveries d "
                                  "WHERE d.group_id=g.id AND d.state='pending') OR g.first_pending_seq IS NOT (SELECT min(seq) "
                                  "FROM deliveries d WHERE d.group_id=g.id AND d.state='pending'))"), [])
        self.assertEqual(self.sql("SELECT s.recipient_id FROM recipient_schedule s WHERE s.pending_count<>(SELECT coalesce(sum(g.pending_count),0) "
                                  "FROM delivery_groups g WHERE g.recipient_id=s.recipient_id AND g.active=1)"), [])

    def open_topic(self, topic, workspace, title):
        source = {"kind": "new_topic", "id": "opening-" + topic, "workspace_id": workspace}
        self.committed(self.save_draft("draft-" + topic, source, topic, "Opening " + title,
                                       opening={"workspace_id": workspace, "title": title, "participants": ["agent-a", "agent-b"]}))
        self.committed(self.prepare("draft-" + topic, topic, submission="submission-" + topic, send_op="open-" + topic))
        self.committed(self.command("topic.create_and_send", {"submission_id": "submission-" + topic}, target={"topic_id": topic}, op="open-" + topic))

    def write_like_the_live_instance(self):
        self.workspace()
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Second outcome", "purpose": "Another line of work",
                                                         "team": ["agent-a", "agent-b"], "coordinator": "agent-b"}))
        authors = ("owner", "agent-a", "agent-b")
        for n in range(1, self.TOPICS + 1):
            topic = "t%d" % n
            self.open_topic(topic, "w1" if n % 2 else "w2", "Topic %d" % n)
            previous = None
            for k in range(self.POSTS - 1):
                author = authors[k % 3]
                others = [who for who in authors if who != author]
                args = {"body": "Post %d in %s by %s. " % (k, topic, author) + "Words " * (k % 7)}
                if k % 4 == 3 and previous:
                    args["reply_to"] = previous
                if k % 5 == 4:
                    args.update(addressees=[others[k % 2]], intent="ask" if k % 10 == 4 else "tell")
                previous = self.committed(self.command("message.post", post_fields(self, author, args), target={"topic_id": topic}, actor=author,
                                                       op="post-%s-%d" % (topic, k)))["message_id"]
            # Two agents write to each other by name, as on live, which is between others for the person.
            for k, (author, to) in enumerate((("agent-a", "agent-b"), ("agent-b", "agent-a"))):
                self.committed(self.command("message.post", {"body": "Between agents %d in %s." % (k, topic), "addressees": [to], "intent": "tell"},
                                            target={"topic_id": topic}, actor=author, op="between-%s-%d" % (topic, k)))
        # Agents acknowledge what they were handed in all but the last four topics.
        for agent in ("agent-a", "agent-b"):
            pending = self.sql("SELECT d.id FROM deliveries d JOIN messages m ON m.id=d.message_id WHERE d.recipient_id=? "
                               "AND d.state='pending' AND m.topic_id NOT IN ('t17','t18','t19','t20') ORDER BY d.seq", (agent,))
            for (delivery_id,) in pending:
                self.committed(self.command("delivery.ack", {}, target={"delivery_id": delivery_id}, actor=agent))
        # The person reads most topics through, some only part way.
        self.through = {}
        for n in range(1, 16):
            seqs = [seq for (seq,) in self.sql("SELECT seq FROM messages WHERE topic_id=? ORDER BY seq", ("t%d" % n,))]
            through = self.through["t%d" % n] = seqs[-1] if n % 3 else seqs[len(seqs) // 2]
            self.committed(self.command("topic.read_through", {"seq": through}, target={"topic_id": "t%d" % n}, op="through-%d" % n))
        for message_id, in self.sql("SELECT id FROM messages WHERE topic_id IN ('t2','t4') AND author_id='agent-a' ORDER BY seq LIMIT 2"):
            self.committed(self.command("message.mark", {"marked": True}, target={"message_id": message_id}, expected={"mark_revision": 0}))
        def update(topic, args, actor="owner"):
            version = self.store.view(actor, "topic", {"topic_id": topic})["topic"]["version"]
            self.committed(self.command("topic.update", args, target={"topic_id": topic}, expected={"topic_revision": version}, actor=actor))
        update("t3", {"state": "waiting", "waiting_on": ["owner"]}, actor="agent-a")
        update("t5", {"state": "done"})
        update("t7", {"state": "review"}, actor="agent-b")
        update("t9", {"archived": True})
        self.committed(self.command("color.set", {"color": "green"}, target={"actor_id": "agent-a"}, expected={"color_revision": 0}))
        for n in range(3):
            self.committed(self.command("memory.create", {"title": "Page %d" % n, "body": "Words " * 40, "attachments": [], "references": []},
                                        target={"item_id": "page-%d" % n, "owner_scope": {"kind": "workspace", "id": "w1"}},
                                        expected={"item_revision": 0}, actor="agent-a"))
