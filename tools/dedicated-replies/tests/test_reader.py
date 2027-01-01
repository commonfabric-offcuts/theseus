"""Offline only. No Messages login, installed application or live paths."""
from __future__ import annotations

import base64
import hashlib
import json
import os
from pathlib import Path
import plistlib
import shutil
import sqlite3
import stat
import struct
import subprocess
import sys
import tempfile
import time
import unittest
import uuid
import zlib

OUT = Path(sys.argv.pop(1)).resolve()
STREAMS = [base64.b64decode(s) for s in (OUT / "streams").read_text().splitlines()]
START = 1_800_000_000_000
DAY = 86_400_000
HANDLE = "sailor@example.invalid"
CHAT = "iMessage;-;" + HANDLE
ANY_CHAT = "any;-;" + HANDLE
MATE = "other@example.invalid"
ACCOUNT = "synthetic-account"
SECRET = "private reply content"


def member(handle):
    return "m-" + hashlib.sha256(handle.encode()).hexdigest()[:12]


def approval(chat="iMessage;+;chat123", identifier="chat123", since=START, handles=(HANDLE, MATE)):
    digest = hashlib.sha256("\n".join([chat, *sorted(handles)]).encode()).hexdigest()
    return dict(alias="g-" + digest[:12], chat=chat, identifier=identifier, digest=digest,
                since_ms=since, members={member(h): h for h in handles})


GROUP = approval()
OTHER = approval("any;+;second", "second")


def encoded(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def guid():
    return str(uuid.uuid4()).upper()


def apple(ms):
    return (ms - 978_307_200_000) * 1_000_000


def directory(path, mode):
    path.mkdir(parents=True)
    path.chmod(mode)
    return path


def write(path, data, mode=0o640):
    path.write_bytes(data)
    path.chmod(mode)


class Intake(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="theseus-synthetic-", dir=OUT)
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        home = self.root / "fake-login"
        self.private = directory(home / ".theseus-replies", 0o700)
        self.source = directory(home / "Library" / "Messages", 0o700) / "chat.db"
        share = directory(self.root / "fake-share", 0o750)
        self.queue = directory(share / "replies", 0o2750)
        self.acks = directory(share / "reply-acks", 0o2750)
        self.candidates = directory(share / "candidates", 0o2750)
        self.policy = dict(enabled=True, generation=1, lapse="catch-up", handle=HANDLE, chat=CHAT,
                           account=ACCOUNT, host_uid=os.getuid(), alias="sailor")
        self.configure()
        self.now = START
        self.db = sqlite3.connect(self.source)
        self.addCleanup(self.db.close)
        self.source.chmod(0o600)
        self.db.executescript("""
            CREATE TABLE message (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT,
              service TEXT DEFAULT 'iMessage', account_guid TEXT DEFAULT 'synthetic-account',
              handle_id INTEGER DEFAULT 1, date INTEGER, is_from_me INTEGER DEFAULT 0,
              associated_message_type INTEGER DEFAULT 0, date_edited INTEGER DEFAULT 0,
              date_retracted INTEGER DEFAULT 0, cache_has_attachments INTEGER DEFAULT 0,
              item_type INTEGER DEFAULT 0, is_system_message INTEGER DEFAULT 0,
              text TEXT, attributedBody BLOB, is_audio_message INTEGER DEFAULT 0,
              associated_message_guid TEXT, balloon_bundle_id TEXT, payload_data BLOB, message_summary_info BLOB);
            CREATE TABLE handle (id TEXT, service TEXT);
            CREATE TABLE chat (guid TEXT, chat_identifier TEXT, service_name TEXT, style INTEGER);
            CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
            CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
            CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
            INSERT INTO handle VALUES ('sailor@example.invalid','iMessage'),('other@example.invalid','iMessage');
        """)
        for index, (chat, style, members) in enumerate([
            (CHAT, 45, [1]), (CHAT, 43, [1]), (CHAT, 45, [1, 2]),
            ("iMessage;-;other@example.invalid", 45, [1]), (CHAT, 45, [2])
        ], 1):
            self.db.execute("INSERT INTO chat VALUES(?,?,'iMessage',?)", (chat, HANDLE, style))
            self.db.executemany("INSERT INTO chat_handle_join VALUES(?,?)", [(index, h) for h in members])
        self.db.commit()

    def configure(self, **changes):
        self.policy.update(changes)
        write(self.private / "policy.json", encoded(self.policy), 0o600)

    def append(self, body=SECRET, chats=(1,), attachment=False, **changes):
        fields = dict(guid=guid(), date=apple(self.now + 1), text=body)
        fields.update(changes)
        sql = "INSERT INTO message ({}) VALUES ({})".format(",".join(fields), ",".join("?" * len(fields)))
        index = self.db.execute(sql, tuple(fields.values())).lastrowid
        for chat in chats:
            self.db.execute("INSERT INTO chat_message_join(chat_id,message_id) VALUES(?,?)", (chat, index))
        if attachment:
            self.db.execute("INSERT INTO message_attachment_join VALUES(?,10)", (index,))
        self.db.commit()
        return fields["guid"]

    def tick(self, want, delta=100, metadata=False, disabled=False, expired=None,
             stop=None, finish=0, recovered=False, offline_first=None, offline_scope=None):
        self.now += delta
        env = dict(os.environ)
        if metadata:
            env["METADATA_ONLY"] = "1"
        if stop:
            env["STOP_AT"] = stop
        env["FINISH_MS"] = str(self.now + finish)
        result = subprocess.run([OUT / "fixture", str(self.now)], cwd=self.root, env=env,
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.stderr, "")
        if stop:
            self.assertEqual((result.returncode, result.stdout), (75, ""))
            return
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout.strip(), want)
        if expired:
            self.assertFalse((self.queue / (expired + ".json")).exists(), "expired reply survived")
        private = self.private / "status.json"
        if offline_first is not None:
            self.assertTrue(private.exists())
        if private.exists() and stat.S_IMODE(self.private.stat().st_mode) == 0o700:
            expected = {"code": want, "at_ms": self.now}
            if recovered:
                expected["code"] = "lapsed"
                if want != "expired":
                    expected["report"] = want
            if expired and (want != "expired" or recovered):
                expected["expired_ms"] = self.now
            if offline_first is not None:
                expected["first_fault"] = offline_first
                expected["fault_generation"] = self.policy["generation"] if offline_scope is None else offline_scope
            else:
                state = self.ledger("SELECT value FROM state")
                if state and "first_fault" in json.loads(state[0][0]):
                    checkpoint = json.loads(state[0][0])
                    expected["first_fault"] = checkpoint["first_fault"]
                    expected["fault_generation"] = checkpoint["generation"]
            self.assertEqual(json.loads(private.read_bytes()), expected)
            self.assertEqual(stat.S_IMODE(private.stat().st_mode), 0o600)
        public = self.queue / "status.json"
        if not self.queue.is_symlink() and public.exists():
            status = json.loads(public.read_bytes())
            self.assertEqual(set(status), {"enabled", "generation", "expires_ms"})
            self.assertEqual(stat.S_IMODE(public.stat().st_mode), 0o640)
            if disabled:
                self.assertFalse(status["enabled"])

    def activate(self):
        self.tick("activated", metadata=True)
        self.assertEqual(self.records(), {})
        self.assertEqual(json.loads((self.queue / "status.json").read_bytes()),
                         dict(enabled=True, generation=self.policy["generation"], expires_ms=self.now + 90000))

    def records(self):
        return {p.stem: json.loads(p.read_bytes()) for p in self.queue.glob("*.json") if p.stem != "status"}

    def ledger(self, sql):
        path = self.private / "state.sqlite3"
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        db = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)
        try:
            return db.execute(sql).fetchall()
        finally:
            db.close()

    def approve(self, *entries):
        self.configure(groups=sorted(entries, key=lambda item: item["alias"]))

    def group_chat(self, members=(1, 2), chat="iMessage;+;chat123", identifier="chat123",
                   service="iMessage", style=43):
        row = self.db.execute("INSERT INTO chat VALUES(?,?,?,?)", (chat, identifier, service, style)).lastrowid
        self.db.executemany("INSERT INTO chat_handle_join VALUES(?,?)", [(row, h) for h in members])
        self.db.commit()
        return (row,)

    def feedback(self):
        files = sorted(self.queue.glob("*.quiet"), key=lambda path: int(path.name.split(".")[1]))
        events = {}
        for path in files:
            data = path.read_bytes()
            self.assertNotIn(b"quoted sentinel", data)
            self.assertNotIn(SECRET.encode(), data)
            event = json.loads(data)
            self.assertEqual(encoded(event), data)
            self.assertEqual(event["guid"], path.name.split(".")[0])
            self.assertNotIn("text", event)
            events[event["guid"]] = event
        return events

    def react(self, target, code=2000, prefix="p:0/", **fields):
        return self.append(body="quoted sentinel", associated_message_guid=prefix + target,
                           associated_message_type=code, **fields)

    def test_feedback_add_change_remove_and_optional_emoji(self):
        self.activate()
        sent = self.now + 1
        target = self.append(is_from_me=1)
        self.tick("ready", metadata=True)
        when = self.now + 1
        love = self.react(target)
        like = self.react(target, 2001, "bp:")
        remove = self.react(target, 3001, "p:12/")
        self.react(target, 2006)
        self.tick("ready")
        result = self.feedback()
        self.assertEqual(list(result), [love, like, remove])
        self.assertEqual(result[love], dict(v=3, kind="tapback", alias="sailor", guid=love, generation=1,
                         sent_ms=when, target_guid=target, target_sent_ms=sent, target_from_me=True,
                         target_digest=hashlib.sha256(SECRET.encode()).hexdigest(), reaction="love", emoji=None,
                         removed=False, **{"from": None}))
        self.assertEqual(result[like], dict(result[love], guid=like, reaction="like"))
        self.assertEqual(result[remove], dict(result[like], guid=remove, removed=True))
        self.db.execute("ALTER TABLE message ADD COLUMN associated_message_emoji TEXT")
        emoji = self.react(target, 2006, associated_message_emoji="👍🏽")
        undo = self.react(target, 3006, associated_message_emoji="👍🏽")
        for bad in ("ab", "", "👨‍👨‍👧‍👦", None):
            self.react(target, 2006, associated_message_emoji=bad)
        self.tick("ready")
        self.assertEqual(list(self.feedback()), [love, like, remove, emoji, undo])
        self.assertEqual(self.feedback()[emoji]["emoji"], "👍🏽")
        self.assertTrue(self.feedback()[undo]["removed"])
        for key in self.feedback():
            write(self.acks / key, key.encode())
        self.tick("ready", metadata=True)
        self.assertFalse(self.feedback())

    def test_feedback_group_checks_before_body_and_stop(self):
        chat = self.group_chat()
        self.approve(GROUP)
        before = self.append(is_from_me=1)
        self.activate()
        target = self.append(chats=chat)
        other = self.append()
        self.tick("ready")
        valid = self.react(target, chats=chat, handle_id=2)
        self.react(other, chats=chat)
        self.react(target, chats=chat, handle_id=3)
        self.react(target, chats=chat, is_from_me=1)
        self.react(before)
        self.react(other, 1000)
        self.react(other, 2007)
        for prefix in ("", "p:/", "p:-1/", "p:0/x", "bp:1/", "p:0/\n"):
            self.react(other, prefix=prefix)
        self.tick("ready", metadata=True)
        self.assertEqual(list(self.feedback()), [valid])
        event = self.feedback()[valid]
        self.assertEqual((event["from"], event["alias"]), (member(MATE), GROUP["alias"]))
        self.assertIsNone(event["target_digest"])
        self.approve()
        self.tick("ready", metadata=True)
        self.assertFalse(self.feedback())

    def enable_receipts(self):
        self.db.executescript("""
            ALTER TABLE message ADD COLUMN date_read INTEGER DEFAULT 0;
            ALTER TABLE chat_message_join ADD COLUMN message_date INTEGER;
            CREATE INDEX recent ON chat_message_join(chat_id, message_date);
            CREATE INDEX by_message ON chat_message_join(message_id);
        """)

    def outgoing(self, sent, read, **fields):
        key = self.append(is_from_me=1, date=apple(sent), date_read=apple(read), **fields)
        self.db.execute("UPDATE chat_message_join SET message_date=? WHERE message_id IN "
                        "(SELECT ROWID FROM message WHERE guid=?)", (apple(sent), key))
        self.db.commit()
        return key

    def test_feedback_receipt_advances_on_update_and_recovers(self):
        self.enable_receipts()
        self.activate()
        first = self.outgoing(self.now + 1, self.now + 2)
        second = self.outgoing(self.now + 5, self.now + 5, date_edited=1)
        self.outgoing(self.now + 6, self.now + 7, chats=(2,))
        self.outgoing(self.now + 8, self.now + 9, account_guid="wrong")
        self.outgoing(self.now + 10, self.now + 11, associated_message_type=2001)
        sent = self.now + 12
        last = self.outgoing(sent, sent)
        self.db.execute("UPDATE message SET date_read=0 WHERE guid=?", (last,))
        self.db.commit()
        self.tick("ready")
        self.assertEqual(list(self.feedback()), [first])
        self.assertNotIn(second, self.feedback())
        read = self.now + 2
        self.db.execute("UPDATE message SET date_read=? WHERE guid=?", (apple(read), last))
        self.db.commit()
        self.tick("", stop="after_read")
        self.tick("ready")
        self.assertEqual(self.feedback()[last], dict(v=4, kind="read", guid=last, alias="sailor",
                         generation=1, sent_ms=sent, read_ms=read, digest=hashlib.sha256(SECRET.encode()).hexdigest()))
        self.assertEqual(json.loads(self.ledger("SELECT value FROM state")[0][0])["read_ns"], apple(read))
        self.tick("ready", metadata=True)
        self.assertEqual(len(self.feedback()), 2)

    def test_feedback_read_lookback_and_expiry_are_distinct(self):
        self.enable_receipts()
        self.activate()
        self.now += 8 * DAY
        self.outgoing(self.now - 7 * DAY, self.now + 5)
        eligible = self.outgoing(self.now - 6 * DAY, self.now + 3)
        self.tick("lapsed")
        self.assertEqual(list(self.feedback()), [eligible])
        self.tick("ready", metadata=True)
        self.assertEqual(list(self.feedback()), [eligible])
        self.tick("expired", delta=DAY, expired=eligible, recovered=True, metadata=True)
        self.assertFalse(self.feedback())

    def test_review_more_recent_photo_does_not_swallow_a_receipt(self):
        self.enable_receipts()
        self.activate()
        key = self.outgoing(self.now + 1, self.now + 2)
        self.outgoing(self.now + 3, self.now + 4, body="\ufffc", attachment=True, cache_has_attachments=1)
        self.tick("ready")
        self.assertFalse(self.feedback())
        self.assertEqual(self.checkpoint()["read_ns"], 0)
        self.tick("ready")
        self.assertEqual(list(self.feedback()), [key])
        self.tick("ready", metadata=True)

    def test_recovery_conflicting_read_stays_local_to_the_guid(self):
        self.enable_receipts()
        self.activate()
        key = self.outgoing(self.now + 1, self.now + 2)
        self.tick("ready")
        original = self.feedback()[key]
        self.outgoing(self.now + 1, self.now + 2, guid=key)
        self.tick("conflict")
        self.assertEqual(self.feedback(), {key: original})
        self.assertEqual(self.ledger("SELECT guid FROM events WHERE conflict=1"), [(key,)])
        fresh = self.append()
        self.tick("ready")
        self.assertIn(fresh, self.records())

    def test_recovery_superseded_read_reservation_releases_the_last_slot(self):
        self.enable_receipts()
        self.activate()
        for _ in range(127):
            self.append()
        self.tick("ready")
        self.tick("ready")
        self.assertEqual(len(self.records()), 127)
        first = self.outgoing(self.now + 1, self.now + 2)
        self.tick(None, stop="after_reservation")
        self.assertFalse(self.feedback())
        latest = self.outgoing(self.now + 1, self.now + 2)
        self.tick("ready")
        self.assertEqual(list(self.feedback()), [latest])
        self.assertNotIn((first,), self.ledger("SELECT guid FROM events WHERE pending=1"))
        write(self.acks / latest, latest.encode())
        self.tick("ready", metadata=True)
        self.assertEqual(self.ledger("SELECT count(*) FROM events WHERE pending=1"), [(127,)])

    def test_recovery_unpublished_read_still_pins_the_original_bubble(self):
        self.enable_receipts()
        self.activate()
        key = self.outgoing(self.now + 1, self.now + 2)
        self.tick(None, stop="after_reservation")
        original = self.ledger("SELECT guid,hash FROM events")
        self.outgoing(self.now + 1, self.now + 2, guid=key, body="different bubble")
        self.tick("conflict")
        self.assertFalse(self.feedback())
        self.assertEqual(self.ledger("SELECT guid,hash FROM events WHERE conflict=1 AND pending<>1"), original)
        fresh = self.outgoing(self.now + 1, self.now + 2)
        self.tick("ready")
        self.assertEqual(list(self.feedback()), [fresh])

    def test_recovery_read_reservation_replays_without_newer_receipt(self):
        self.enable_receipts()
        self.activate()
        key = self.outgoing(self.now + 1, self.now + 2)
        self.tick(None, stop="after_reservation")
        self.tick("ready")
        self.assertEqual(list(self.feedback()), [key])
        self.tick("ready", metadata=True)
        self.assertEqual(self.ledger("SELECT guid FROM events WHERE pending=1"), [(key,)])

    def test_review_read_advance_on_same_guid_waits_for_prior_ack(self):
        self.enable_receipts()
        self.activate()
        start = self.now + 2
        key = self.outgoing(self.now + 1, start)
        self.tick("ready")
        later = self.now + 1
        self.db.execute("UPDATE message SET date_read=? WHERE guid=?", (apple(later), key))
        self.db.commit()
        self.tick("ready")
        self.assertEqual(self.checkpoint()["read_ns"], apple(start))
        self.assertEqual(self.feedback()[key]["read_ms"], start)
        write(self.acks / key, key.encode())
        self.tick("ready")
        self.assertEqual(self.feedback()[key]["read_ms"], later)
        self.assertEqual(self.checkpoint()["read_ns"], apple(later))
        self.tick("invalidReceipt", metadata=True)
        self.assertEqual(list(self.feedback()), [key])
        (self.acks / key).unlink()
        write(self.acks / key, key.encode())
        self.tick("ready", metadata=True)
        self.assertFalse(self.feedback())

    def test_feedback_reader_to_hosted_status_and_next_wake(self):
        from dataclasses import replace
        from unittest.mock import patch

        repo = Path(__file__).resolve().parents[3]
        with patch.object(sys, "path", [str(repo), str(repo / "tests"), *sys.path]):
            import test_imessage_intake as fixture
            from aim_next import imessage_reply as reply
            from tools import imessage_reply_spool as wire

        core = fixture.IntakeFixture()
        self.addCleanup(core.doCleanups)
        core.setUp()
        reply.configure(core.store, person="owner", alias="sailor", recipient=HANDLE)
        core.spool = replace(core.spool, root=self.queue.parent, group=self.queue.stat().st_gid)
        relay = core.intake(fixture.RELAY)
        assistant = core.intake(fixture.ASSISTANT)

        self.enable_receipts()
        self.activate()
        source = self.append()
        self.tick("ready")
        words = "synthetic 👋🏽 reply"
        with patch.object(wire, "_now_ms", lambda: self.now), patch.object(reply, "_now_ms", lambda: self.now):
            relay.receive(source)
            self.assertEqual(assistant.read(source), self.records()[source])
            reply.reply(assistant, source, words, [], lambda *a, **k: "sent")
            target = self.outgoing(self.now + 1, self.now + 2, body=words)
            heart = self.react(target, date=apple(self.now + 3))
            self.tick("ready", stop="after_event")
            self.tick("ready")
            self.assertEqual(set(self.feedback()), {heart, target})
            before = core.sql("SELECT id FROM messages")
            for _ in range(2):
                with core.spool.directory("replies") as directory:
                    fixture.scan(relay, directory)
            self.assertEqual(core.sql("SELECT id FROM messages"), before)
            self.tick("ready", metadata=True)
            self.assertFalse(self.feedback())
            self.assertEqual(list(self.records()), [source])
            result = reply.status(assistant, source, lambda *a, **k: "sent")["messages"][0]
            self.assertEqual(result["reactions"][0]["reaction"], "love")
            self.assertIn("Read at ", result["read"])
            another = self.append()
            self.tick("ready")
            relay.receive(another)
            context = assistant.read(another)["reply_context"]
            self.assertEqual(context["reactions"], result["reactions"])
            self.assertEqual(context["read"], result["read"])
            self.assertNotIn(words, str(core.sql("SELECT * FROM metadata")))

    def test_feedback_old_checkpoint_stays_text_only_until_new_grant(self):
        self.enable_receipts()
        self.activate()
        state = self.checkpoint()
        self.assertEqual(state.pop("read_ns"), 0)
        with sqlite3.connect(self.private / "state.sqlite3") as db:
            db.execute("UPDATE state SET value=?", (json.dumps(state),))
        target = self.outgoing(self.now + 1, self.now + 2)
        self.react(target)
        self.tick("ready", metadata=True)
        self.assertFalse(self.feedback())
        self.assertNotIn("read_ns", self.checkpoint())
        self.configure(generation=2)
        self.activate()
        self.react(target)
        self.tick("ready", metadata=True)
        self.assertFalse(self.feedback())
        fresh = self.outgoing(self.now + 1, self.now + 2)
        self.tick("ready")
        self.assertEqual(list(self.feedback()), [fresh])

    def test_feedback_large_join_needs_reverse_lookup_for_chat_uniqueness(self):
        self.enable_receipts()
        self.db.execute("DROP INDEX by_message")
        self.db.executemany("INSERT INTO chat_message_join(chat_id,message_id) VALUES(2,?)",
                            ((i,) for i in range(10000, 14097)))
        self.db.commit()
        self.activate()
        key = self.outgoing(self.now + 1, self.now + 2)
        self.tick("ready", metadata=True)
        self.assertFalse(self.feedback())
        self.assertEqual(self.checkpoint()["read_ns"], 0)
        self.db.execute("CREATE INDEX by_message ON chat_message_join(message_id)")
        self.db.commit()
        self.tick("ready")
        self.assertEqual(list(self.feedback()), [key])

    def test_feedback_receipt_rejects_automatic_membership_index(self):
        self.enable_receipts()
        self.db.execute("DROP INDEX by_message")
        # A populated history with planner statistics can turn a correlated
        # scan into SEARCH ... USING AUTOMATIC COVERING INDEX. Building that
        # temporary index still visits the whole join table.
        self.db.executemany("INSERT INTO message(ROWID,date) VALUES(?,1)", ((i,) for i in range(1, 4098)))
        self.db.execute("INSERT INTO chat_message_join SELECT 1,ROWID,date FROM message")
        self.db.commit()
        self.activate()
        read = self.now + 2
        key = self.outgoing(self.now + 1, read)
        self.db.execute("ANALYZE")
        self.db.commit()
        self.tick("ready")
        self.assertEqual(self.checkpoint()["read_ns"], 0)
        self.assertFalse(self.feedback())
        self.db.execute("CREATE INDEX by_message ON chat_message_join(message_id)")
        self.db.commit()
        self.tick("ready")
        self.assertEqual(self.checkpoint()["read_ns"], apple(read))
        self.assertEqual(list(self.feedback()), [key])
        self.tick("ready", metadata=True)
        self.assertEqual(list(self.feedback()), [key])

    def test_feedback_receipt_fallback_limits_rows_without_date_index(self):
        self.enable_receipts()
        self.db.execute("DROP INDEX recent")
        self.activate()
        self.outgoing(self.now + 1, self.now + 10)
        # A gap in both ROWID windows simulates unrelated history without
        # running a full catch-up or filling the private queue.
        self.db.execute("INSERT INTO message(ROWID,service) VALUES(5000,'unrelated')")
        self.db.execute("INSERT INTO chat_message_join(ROWID,chat_id,message_id) VALUES(5000,2,5000)")
        fresh = self.outgoing(self.now + 2, self.now + 3)
        self.tick("ready")
        self.assertEqual(list(self.feedback()), [fresh])

    def test_direct_and_group_share_cursor_and_distinguish_senders(self):
        chat = self.group_chat(members=(2, 1))
        self.approve(GROUP)
        self.append(chats=chat)
        self.activate()
        sent = self.now + 1
        direct = self.append()
        first = self.append(chats=chat)
        second = self.append(chats=chat, handle_id=2)
        self.tick("ready")
        expected = {direct: dict(v=1, guid=direct, alias="sailor", generation=1, sent_ms=sent, text=SECRET)}
        for key, sender in [(first, member(HANDLE)), (second, member(MATE))]:
            expected[key] = dict(v=2, guid=key, alias=GROUP["alias"], generation=1, sent_ms=sent,
                                 text=SECRET, **{"from": sender})
        self.assertEqual(self.records(), expected)
        for key, event in expected.items():
            self.assertEqual((self.queue / (key + ".json")).read_bytes(), encoded(event))
        # A fresh process must validate both formats and keep their receipts independent.
        write(self.acks / first, first.encode())
        self.tick("ready", metadata=True)
        del expected[first]
        self.assertEqual(self.records(), expected)
        self.configure(enabled=False)
        self.tick("paused", metadata=True, disabled=True)
        self.assertFalse(self.records())

    def test_group_guid_and_identifier_are_independent_exact_selectors(self):
        self.approve(dict(GROUP, identifier="thread456"))
        selected = self.group_chat(identifier="thread456")
        self.activate()
        self.append(chats=self.group_chat())
        self.append(chats=self.group_chat(chat="iMessage;+;thread456", identifier="thread456"))
        self.tick("ready", metadata=True)
        self.assertFalse(self.records())
        key = self.append(chats=selected, handle_id=2)
        self.tick("ready")
        self.assertEqual(set(self.records()), {key})
        self.assertEqual(self.records()[key]["from"], member(MATE))

    def test_group_record_requires_sender_on_restart(self):
        self.approve(GROUP)
        chat = self.group_chat()
        self.activate()
        key = self.append(chats=chat)
        self.tick("ready")
        event = self.records()[key]
        del event["from"]
        write(self.queue / (key + ".json"), encoded(event))
        self.tick("invalidRecord", metadata=True, disabled=True)

    def test_group_metadata_rejections_never_read_a_body(self):
        self.approve(GROUP)
        chat = self.group_chat()
        self.db.executemany("INSERT INTO handle VALUES(?,?)", [
            ("third@example.invalid", "iMessage"), (HANDLE, "iMessage"),
            ("other@example.invalid", "SMS"), ("OTHER@example.invalid", "iMessage")])
        self.db.commit()
        self.activate()
        for fields in [dict(chat="any;+;chat123"), dict(chat="iMessage;+;chat456"),
                       dict(identifier="chat456"), dict(style=45), dict(service="SMS")]:
            self.append(chats=self.group_chat(**fields))
        # Extra, missing, duplicate, dangling, substituted, non-iMessage and case-changed handles.
        for members in [(1, 2, 3), (1, 2, 99), (1,), (1, 1), (1, 4), (1, 99), (1, 3), (1, 5), (1, 6)]:
            self.append(chats=self.group_chat(members))
        for fields in [dict(handle_id=3), dict(handle_id=4), dict(is_from_me=1), dict(service="SMS"),
                       dict(account_guid=ACCOUNT.upper()), dict(date_edited=1),
                       dict(date_retracted=1), dict(associated_message_type=1), dict(is_system_message=1)]:
            self.append(chats=chat, **fields)
        self.append(chats=chat + (1,))
        self.tick("ready", metadata=True)
        self.assertFalse(self.records())
        self.db.execute("INSERT INTO chat_handle_join VALUES(?,3)", chat)
        self.append(chats=chat, handle_id=2)
        self.tick("ready", metadata=True)
        self.assertFalse(self.records())

    def test_group_discovery_is_metadata_only_and_survives_stop(self):
        self.db.execute("ALTER TABLE chat ADD COLUMN display_name TEXT")
        self.db.execute("INSERT INTO chat (guid,chat_identifier,service_name,style,display_name) "
                        "VALUES(?,?,'iMessage',43,?)", (GROUP["chat"], GROUP["identifier"], 'A/⚓ "sailing"'))
        row = self.db.execute("SELECT last_insert_rowid()").fetchone()[0]
        self.db.executemany("INSERT INTO chat_handle_join VALUES(?,?)", [(row, 1), (row, 2)])
        self.db.commit()
        self.activate()
        self.append(chats=(row,))
        self.tick("ready", metadata=True)
        path = self.candidates / (GROUP["digest"] + ".json")
        self.assertEqual(path.read_bytes(), encoded(dict(v=1, digest=GROUP["digest"], guid=GROUP["chat"],
                         display_name='A/⚓ "sailing"', first_seen_ms=START + 100,
                         identifier="chat123", members=sorted([HANDLE, MATE]))))
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o640)
        original = path.stat().st_ino, path.read_bytes()
        self.approve(GROUP)
        self.tick("ready", metadata=True)
        self.assertFalse(self.records())
        self.approve()
        self.append(chats=(row,))
        self.tick("ready", metadata=True)
        self.assertEqual((path.stat().st_ino, path.read_bytes()), original)
        self.assertFalse(self.records())
        self.db.execute("DELETE FROM chat WHERE ROWID=?", (row,))
        self.db.commit()
        self.tick("ready", metadata=True)
        self.assertFalse(list(self.candidates.iterdir()))

    def test_candidate_ahead_of_clock_does_not_override_the_lease(self):
        self.activate()
        chat = self.group_chat()
        # A later pass published metadata, then exited before checkpointing.
        # The clock is corrected to a time after the last valid lease check.
        path = self.candidates / (GROUP["digest"] + ".json")
        contents = encoded(dict(v=1, digest=GROUP["digest"], display_name=None,
                                first_seen_ms=self.now + 5000, guid=GROUP["chat"],
                                identifier=GROUP["identifier"], members=sorted([HANDLE, MATE])))
        write(path, contents)
        original = path.stat().st_ino
        self.append(chats=chat)
        self.tick("ready", metadata=True)
        direct = self.append()
        self.tick("ready")
        self.assertEqual(set(self.records()), {direct})
        self.assertEqual((path.stat().st_ino, path.read_bytes()), (original, contents))
        # Moving before the saved lease check still revokes the generation.
        self.tick("staleConsent", delta=-1, metadata=True, disabled=True)

    def test_candidate_with_invalid_discovery_time_still_fails_closed(self):
        self.group_chat()
        self.activate()
        path = self.candidates / (GROUP["digest"] + ".json")
        write(path, encoded(dict(json.loads(path.read_bytes()), first_seen_ms=0)))
        self.tick("invalidRecord", metadata=True, disabled=True)

    def test_group_candidates_require_exact_direct_member_and_valid_joins(self):
        self.db.executemany("INSERT INTO handle VALUES(?,?)", [
            ("+12025550199", "iMessage"), (HANDLE.upper(), "iMessage"), ("no", "iMessage"),
            (MATE, "SMS"), (MATE + "\x00invalid", "iMessage"), (MATE.upper(), "iMessage")])
        for index, members in enumerate([(1, 5), (1, 2, 99), (1, 2, 2), (1, 6), (1, 7),
                                         (1, 2, 8), (4, 2), (2, 3)]):
            self.group_chat(members, chat="iMessage;+;bad" + str(index))
        for fields in [dict(chat="any;-;bad"), dict(identifier="bad name"), dict(service="SMS"),
                       dict(style=45), dict(chat="iMessage;+;bad\x00guid")]:
            self.group_chat(**fields)
        chat = self.group_chat()
        self.activate()
        path = self.candidates / (GROUP["digest"] + ".json")
        self.assertEqual(list(self.candidates.iterdir()), [path])
        self.assertIsNone(json.loads(path.read_bytes())["display_name"])
        self.approve(GROUP)
        self.db.execute("INSERT INTO chat_handle_join VALUES(?,3)", chat)
        self.append(chats=chat)
        self.tick("ready", metadata=True)
        bigger = approval(handles=(HANDLE, MATE, "+12025550199"))
        new = self.candidates / (bigger["digest"] + ".json")
        self.assertEqual(list(self.candidates.iterdir()), [new])
        self.assertEqual(json.loads(new.read_bytes())["members"], sorted(bigger["members"].values()))
        self.configure(enabled=False)
        self.tick("paused", metadata=True, disabled=True)
        self.assertFalse(list(self.candidates.iterdir()))

    def test_two_approvals_before_scan_have_independent_time_and_cursor(self):
        a = self.group_chat()
        b = self.group_chat(chat=OTHER["chat"], identifier="second")
        self.activate()
        self.append(chats=a, date=apple(self.now + 150))
        self.tick("ready", metadata=True)
        first, second = self.now + 10, self.now + 40
        one, two = dict(GROUP, since_ms=first), dict(OTHER, since_ms=second)
        self.approve(one)
        self.append(chats=a, date=apple(first - 1))
        self.append(chats=a, date=apple(first))
        after = self.append(chats=a, date=apple(first + 1))
        self.append(chats=b, date=apple(second - 1))
        self.approve(one, two)
        self.append(chats=b, date=apple(second))
        later = self.append(chats=b, date=apple(second + 1))
        self.tick("ready")
        expected = {after: (one["alias"], first + 1), later: (two["alias"], second + 1)}
        self.assertEqual({k: (v["alias"], v["sent_ms"]) for k, v in self.records().items()}, expected)
        for group in [one, two]:
            row = self.checkpoint()["groups"][group["digest"]]
            self.assertEqual((row["activation"], row["boundary"]), (group["since_ms"], 1))
        self.approve(one, two)
        # Late arrivals above the cursor after restart. The SQLite authorizer
        # denies even preparing a query that selects text or attributedBody.
        for chat, start in [(a, first), (b, second)]:
            for date in [apple(start - 1), apple(start), apple(start + 1) - 1]:
                self.append(chats=chat, date=date)
        self.tick("ready", metadata=True)
        self.assertEqual({k: (v["alias"], v["sent_ms"]) for k, v in self.records().items()}, expected)
        self.assertEqual(self.checkpoint()["groups"][one["digest"]]["boundary"], 1)

    def test_group_cutoff_and_replayed_wake_through_core(self):
        from dataclasses import replace
        from unittest.mock import patch

        repo = Path(__file__).resolve().parents[3]
        if not (repo / "aim_next/imessage_chats.py").is_file():
            self.skipTest("Needs the group enrollment Core in the combined checkout")
        with patch.object(sys, "path", [str(repo), str(repo / "tests"), *sys.path]):
            import test_imessage_chats as fixture
            from aim_next.imessage_intake import _wake
            from tools import imessage_reply_spool

        # Use the synthetic Core instance with the Swift fixture's actual files.
        core = fixture.ChatCase()
        self.addCleanup(core.doCleanups)
        with patch.object(fixture, "ADDRESS", HANDLE):
            core.setUp()
        core.spool = replace(core.spool, root=self.queue.parent, group=self.queue.stat().st_gid)
        core.receiver = core.intake(fixture.RELAY)

        def wake(key):
            return core.receiver._read("relay", lambda db, binding: _wake(db, binding, key))

        self.group_chat()
        b = self.group_chat(chat=OTHER["chat"], identifier="second")
        self.activate()
        with patch.object(fixture.chats, "_now_ms", lambda: self.now), \
                patch.object(imessage_reply_spool, "_now_ms", lambda: self.now):
            core.scan()
            offers = {chat["alias"]: chat for chat in core.chats()}
            # An active first chat gives the early wake a real, older group epoch.
            first = core.approve(offers[GROUP["alias"]])
            one = dict(GROUP, since_ms=first["at_ms"])
            self.approve(one)
            core.apply(first)
            self.tick("ready", metadata=True)
            second = core.approve(offers[OTHER["alias"]])
            start = second["at_ms"]
            self.approve(one, dict(OTHER, since_ms=start))
            self.append(chats=b, date=apple(start - 1))
            self.append(chats=b, date=apple(start))
            self.tick("ready", metadata=True)
            self.assertEqual(self.records(), {})

            stale = self.append("early wake", chats=b, date=apple(start + 1))
            self.tick("ready")
            core.receiver.receive(stale)
            original = wake(stale)
            core.read_tool(stale)
            core.apply(second)
            fresh = self.append("fresh wake", chats=b, date=apple(start + 1))
            self.tick("ready")
            self.assertNotEqual(stale, fresh)
            events = self.records()
            self.assertEqual({k: (v["alias"], v["sent_ms"]) for k, v in events.items()},
                             {k: (OTHER["alias"], start + 1) for k in (stale, fresh)})
            relay = core.intake(fixture.RELAY)
            relay.receive(stale)
            self.assertEqual(wake(stale), original)
            self.assertEqual(core.spool.payload(stale, original["stamp"])[0], events[stale])
            core.read_tool(stale)
            relay.receive(fresh)
            self.assertLess(original["chat_epoch"], wake(fresh)["chat_epoch"])
            self.assertEqual(core.read_tool(fresh, ok=True)["event"], events[fresh])
            self.assertEqual(events[fresh]["text"], "fresh wake")

    def test_group_changes_keep_only_continuous_approval_and_direct_queue_on_restart(self):
        a = self.group_chat()
        b = self.group_chat(chat=OTHER["chat"], identifier="second")
        self.approve(GROUP)
        self.activate()
        direct = self.append()
        original = self.append(chats=a)
        self.tick("ready")
        expected = self.records()
        self.assertEqual(set(expected), {direct, original})
        second = dict(OTHER, since_ms=self.now + 10)
        self.append(chats=b)
        self.approve(second, GROUP)
        self.tick("ready", metadata=True)
        added = self.append(chats=b)
        self.tick(None, stop="after_event")
        self.tick("ready")
        self.assertEqual(set(self.records()), {direct, original, added})
        self.approve(GROUP)
        self.tick("ready", metadata=True)
        self.assertEqual(self.records(), expected)
        self.assertEqual(set(self.checkpoint()["groups"]), {GROUP["digest"]})
        self.assertEqual({k for k, in self.ledger("SELECT guid FROM events WHERE pending=1")}, set(expected))
        self.approve(dict(GROUP, since_ms=self.now + 30))
        self.append(chats=a)
        self.tick("ready", metadata=True)
        self.assertEqual(set(self.records()), {direct})
        self.append(chats=a)
        self.tick("ready")
        self.configure(lapse="skip")
        self.tick("changedIdentity", metadata=True, disabled=True)
        self.assertFalse(self.records())
        self.assertFalse(list(self.candidates.iterdir()))

    def test_group_pause_generation_and_skip_lapse_clear_every_queue(self):
        a = self.group_chat()
        self.configure(lapse="skip", groups=[GROUP])
        self.activate()
        for change in ["skip", "generation", "pause"]:
            self.append(chats=a)
            self.append()
            self.tick("ready")
            self.assertEqual(len(self.records()), 2)
            self.append(chats=a)
            if change == "skip":
                self.tick("lapsed", metadata=True, delta=90_000)
            elif change == "generation":
                self.configure(generation=2)
                self.activate()
            else:
                self.configure(enabled=False)
                self.tick("paused", metadata=True, disabled=True)
            self.assertFalse(self.records())

    def test_groups_are_sorted_unique_exact_and_policy_is_bounded(self):
        many = sorted([approval("any;+;c" + str(n)) for n in range(20)], key=lambda g: g["alias"])
        self.approve(*many)
        self.assertGreater(len(encoded(self.policy)), 4096)
        self.activate()
        for bad in [many[::-1], [GROUP, GROUP], [dict(GROUP, since_ms=0)], [dict(GROUP, digest="a"*64)],
                    [approval(handles=(MATE, "+12025550123"))], [dict(GROUP, members={"a": HANDLE, "b": MATE})]]:
            self.configure(groups=bad)
            self.tick("invalidPolicy", metadata=True, disabled=True)
        self.approve(*(approval("any;+;c" + str(n)) for n in range(100)))
        self.assertGreater(len(encoded(self.policy)), 16384)
        self.tick("unsafePath", metadata=True, disabled=True)

    def test_stop_clears_interrupted_reservation_without_opening_text(self):
        chat = self.group_chat()
        self.approve(GROUP)
        self.activate()
        direct = self.append()
        self.tick("ready")
        group = self.append(chats=chat)
        self.tick(None, stop="after_reservation")
        self.assertEqual(set(self.records()), {direct})
        self.assertEqual({k for k, in self.ledger("SELECT guid FROM events WHERE pending=1")}, {direct, group})
        self.approve()
        self.tick("ready", metadata=True)
        self.assertEqual(self.ledger("SELECT guid FROM events WHERE pending=1"), [(direct,)])
        self.assertEqual(set(self.records()), {direct})
        self.assertEqual(self.checkpoint()["groups"], {})

    def test_candidate_directory_and_files_fail_closed_without_following_links(self):
        self.group_chat()
        self.activate()
        path = self.candidates / (GROUP["digest"] + ".json")
        target = self.root / "private"
        path.rename(target)
        path.symlink_to(target)
        self.tick("unsafePath", metadata=True, disabled=True)
        self.assertTrue(path.is_symlink() and target.is_file())
        path.unlink()
        self.candidates.chmod(0o2770)
        self.configure(generation=2)
        self.tick("unsafePath", metadata=True, disabled=True)
        self.assertFalse(list(self.candidates.iterdir()))

    def test_group_metadata_only_when_alias_or_time_is_unapproved(self):
        chat = self.group_chat()
        self.activate()
        since = self.now + 80
        self.append(chats=chat, date=apple(since - 1))
        self.approve(dict(GROUP, since_ms=since))
        self.tick("ready", metadata=True)
        accepted = self.append(chats=chat)
        self.tick("ready")
        self.assertEqual(set(self.records()), {accepted})
        self.approve()
        self.tick("ready", metadata=True)
        self.assertFalse(self.records())
        self.assertTrue((self.candidates / (GROUP["digest"] + ".json")).is_file())
        self.approve(dict(GROUP, since_ms=self.now + 2))
        self.append(chats=chat)
        self.tick("ready", metadata=True)
        fresh = self.append(chats=chat)
        self.tick("ready")
        self.assertEqual(set(self.records()), {fresh})

    def test_direct_only_upgrade_retains_lease_and_reservation(self):
        self.candidates.rmdir()
        self.activate()
        direct = self.append()
        self.tick("ready")
        # Recreate the old direct-only private ledger schema.
        db = sqlite3.connect(self.private / "state.sqlite3")
        try:
            state = self.checkpoint()
            db.execute("ALTER TABLE events DROP COLUMN group_alias")
            del state["groups"]
            db.execute("UPDATE state SET value=?", (encoded(state).decode(),))
            db.commit()
        finally:
            db.close()
        self.tick("ready", metadata=True)
        directory(self.candidates, 0o2750)
        self.approve()
        self.tick("ready", metadata=True)
        self.assertEqual(set(self.records()), {direct})
        self.assertEqual(self.ledger("SELECT guid FROM events WHERE pending=1"), [(direct,)])

    def test_dedicated_account_is_excluded_from_candidates_and_cannot_send(self):
        account = "reader@example.invalid"
        self.configure(account=account)
        self.db.execute("INSERT INTO handle VALUES(?, 'iMessage')", (account,))
        chat = self.group_chat((1, 3, 2))
        self.approve(GROUP)
        self.activate()
        candidate = self.candidates / (GROUP["digest"] + ".json")
        self.assertEqual(json.loads(candidate.read_bytes())["members"], sorted([HANDLE, MATE]))
        self.append(chats=chat, handle_id=3, account_guid=account)
        self.tick("ready", metadata=True)
        other = self.append(chats=chat, handle_id=2, account_guid=account)
        self.tick("ready")
        self.assertEqual(set(self.records()), {other})

    def test_bad_group_enrollment_fails_closed(self):
        for change in [dict(alias="sailor"), dict(alias="mate"), dict(alias="Bad alias"),
                       dict(chat="SMS;+;chat123"), dict(chat="any;-;chat123"), dict(identifier=""),
                       dict(chat="any;+;"), dict(chat="iMessage;+;chat123\x00extra"),
                       dict(members={"sailor": "+12025550100", "mate": HANDLE}),
                       dict(identifier="chat123\x00else"), dict(extra="unknown"),
                       dict(members={"a": HANDLE}), dict(members={"a": HANDLE, "b": HANDLE.upper()}),
                       dict(members={"a": HANDLE, "b": ""}), dict(members={"a": HANDLE, "b!": "+12025550100"}),
                       dict(members=dict(GROUP["members"], third="+12025550100"))]:
            with self.subTest(change=change):
                self.approve(dict(GROUP, **change))
                self.tick("invalidPolicy", metadata=True, disabled=True)
                self.assertFalse(self.records())

    def test_group_event_limit_includes_attribution(self):
        self.approve(GROUP)
        chat = self.group_chat()
        self.activate()
        key = guid()
        stub = dict(v=2, guid=key, alias=GROUP["alias"], generation=1, sent_ms=self.now + 1,
                    text="", **{"from": member(HANDLE)})
        size = 16384 - len(encoded(stub))
        self.append("x" * size, guid=key, chats=chat)
        self.append("x" * (size + 1), chats=chat)
        self.tick("invalidRecord")
        self.assertEqual(set(self.records()), {key})
        self.assertEqual((self.queue / (key + ".json")).stat().st_size, 16384)

    def test_history_pause_and_resume(self):
        self.append(date=apple(START + 5000))
        self.activate()
        self.append(date=apple(START))
        self.append(date=apple(self.now))
        self.append(date=apple(self.now + 10000))
        self.append(date="untrusted")
        self.tick("ready", metadata=True)
        self.assertFalse(self.records())
        one = self.append()
        self.tick("ready")
        self.assertEqual(set(self.records()), {one})
        self.configure(enabled=False)
        self.tick("paused", metadata=True, disabled=True)
        self.assertFalse(self.records())
        self.append()
        self.configure(enabled=True)
        self.tick("staleConsent", metadata=True, disabled=True)
        self.configure(generation=2)
        self.activate()
        self.append(date=apple(START + 110))
        self.tick("ready", metadata=True)
        self.assertFalse(self.records())
        latest = self.append()
        self.tick("ready")
        self.assertEqual(self.records()[latest]["generation"], 2)
        state = json.loads(self.ledger("SELECT value FROM state")[0][0])
        self.assertEqual((state["boundary"], state["cursor"]), (7, 9))

    def test_tied_timestamps_keep_original_publication_times_after_restart(self):
        self.activate()
        first = self.append("Question", guid="FFFFFFFF-2222-4333-8888-AAAAAAAAAAAA")
        second = self.append("Follow-up", guid="00000000-2222-4333-8888-AAAAAAAAAAAA")
        self.tick("ready")
        events = self.records()
        self.assertEqual(events[first]["sent_ms"], events[second]["sent_ms"])

        def stamps():
            return [(info.st_mtime_ns, info.st_ino) for info in
                    ((self.queue / (key + ".json")).stat() for key in (first, second))]
        original = stamps()
        self.assertLessEqual(original[0][0], original[1][0])
        self.tick("ready", metadata=True)
        self.assertEqual(stamps(), original)
        self.configure(enabled=False)
        self.tick("paused", metadata=True, disabled=True)
        self.assertFalse(self.records())

    def test_paused_does_not_open_store(self):
        self.source.unlink()
        self.configure(enabled=False)
        self.tick("paused", metadata=True, disabled=True)
        self.assertFalse(self.source.exists())

    def test_filters_before_body(self):
        self.check_direct_chat(CHAT, ANY_CHAT)

    def test_any_direct_chat_filters_before_body(self):
        self.check_direct_chat(ANY_CHAT, CHAT)

    def check_direct_chat(self, selected, other):
        self.configure(chat=selected)
        self.db.execute("UPDATE chat SET guid=? WHERE guid=?", (selected, CHAT))
        self.db.commit()
        self.activate()
        # Even the other supported prefix must not match the configured chat.
        for chat, identifier, service in [
            (other, HANDLE, "iMessage"), (selected + ".other", HANDLE, "iMessage"),
            ("SMS;-;" + HANDLE, HANDLE, "iMessage"), ("any;+;" + HANDLE, HANDLE, "iMessage"),
            (selected, HANDLE.upper(), "iMessage"), (selected, HANDLE, "SMS"),
        ]:
            index = self.db.execute("INSERT INTO chat VALUES(?,?,?,45)", (chat, identifier, service)).lastrowid
            self.db.execute("INSERT INTO chat_handle_join VALUES(?,1)", (index,))
            self.append(chats=(index,))
        for fields in [
            dict(chats=()), dict(chats=(1, 2)), dict(chats=(2,)), dict(chats=(3,)), dict(chats=(4,)),
            dict(chats=(5,), handle_id=2), dict(chats=(5,)), dict(handle_id=2), dict(is_from_me=1),
            dict(account_guid=ACCOUNT.upper()), dict(service="SMS"), dict(associated_message_type=2001),
            dict(associated_message_guid=guid()), dict(date_edited=1), dict(date_retracted=1),
            dict(cache_has_attachments=None), dict(item_type=1), dict(is_system_message=1),
            dict(is_audio_message=1), dict(balloon_bundle_id="ext"), dict(guid="../unsafe"),
            dict(guid=guid().lower()), dict(guid=guid() + "\0hidden"), dict(date=None),
        ]:
            self.append(**fields)
        self.tick("ready", metadata=True)
        self.assertFalse(self.records())
        self.db.execute("UPDATE handle SET service='SMS' WHERE ROWID=1")
        self.append()
        self.tick("ready", metadata=True)
        self.assertFalse(self.records())
        self.db.execute("UPDATE handle SET service='iMessage' WHERE ROWID=1")
        sent = self.now + 1
        key = self.append()
        self.tick("ready")
        self.assertEqual(self.records(), {key: dict(v=1, guid=key, alias="sailor", generation=1,
                                                   sent_ms=sent, text=SECRET)})

    def test_reject_non_direct_or_inexact_chat_policy(self):
        for chat in [
            "SMS;-;" + HANDLE, "RCS;-;" + HANDLE, "iMessage;+;" + HANDLE, "any;+;" + HANDLE,
            "*;-;" + HANDLE, "Any;-;" + HANDLE, "any;-;*", "any;-;" + HANDLE.upper(),
            CHAT + ".other", "any;-;other@example.invalid",
        ]:
            with self.subTest(chat=chat):
                self.configure(chat=chat)
                self.tick("invalidPolicy", metadata=True, disabled=True)
                self.assertFalse(self.records())

    def test_chat_handle_matches_bytes_even_for_equivalent_unicode(self):
        self.configure(handle="K@example.invalid", chat="any;-;\N{KELVIN SIGN}@example.invalid")
        self.tick("invalidPolicy", metadata=True, disabled=True)
        self.assertFalse(self.records())

    def test_direct_chat_prefix_change_requires_fresh_consent(self):
        self.activate()
        self.configure(chat=ANY_CHAT)
        self.tick("changedIdentity", metadata=True, disabled=True)
        self.assertFalse(self.records())

    def test_supported_streams_and_text(self):
        self.activate()
        sent = self.now + 1
        events = {self.append(None, attributedBody=stream): text for stream, text in zip(
            STREAMS, ["Eau é 🐶 \nread"] * 2 + ["Hi" + "." * 178] * 2)}
        self.assertEqual(len(events), 4)
        events[self.append()] = SECRET
        self.tick("ready")
        self.assertEqual(self.records(), {key: dict(v=1, guid=key, alias="sailor", generation=1,
                                                     sent_ms=sent, text=text) for key, text in events.items()})
        for key in events:
            self.assertEqual(stat.S_IMODE((self.queue / (key + ".json")).stat().st_mode), 0o640)
        self.assertNotIn(SECRET.encode(), (self.private / "state.sqlite3").read_bytes())
        self.tick("ready")
        self.assertEqual(len(self.records()), 5)

    def test_punctuation_is_not_a_filename(self):
        self.activate()
        texts = ["Remind me at 3.30", "Paid $12.50", "See example.com", "Update to v2.1",
                 "Yes.Tomorrow", "example.com", "3.30", "v2.1"]
        keys = {self.append(text): text for text in texts}
        for filename in ["report.pdf", "IMG 0001.JPG", "meeting notes.docx", "private.heic"]:
            self.append(filename)
        self.tick("ready")
        self.assertEqual({key: event["text"] for key, event in self.records().items()}, keys)

    def image_setup(self):
        self.originals = {}
        self.images = directory(self.source.parent / "Attachments", 0o700)
        self.db.execute("""CREATE TABLE attachment (filename TEXT, mime_type TEXT, is_outgoing INTEGER DEFAULT 0,
                         is_sticker INTEGER DEFAULT 0, transfer_state INTEGER DEFAULT 5)""")
        self.group = self.group_chat()
        self.configure(alias="synthetic", groups=[GROUP])
        self.activate()
        self.png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
        direct = dict(token="one", generation=1, assistant="agent-a", account=ACCOUNT, chat=CHAT, identifier=HANDLE,
                      participants=[HANDLE], since_ms=self.now, boundary=0, third_party_agreement=True)
        group = dict(direct, token="two", participants=sorted([HANDLE, MATE]), chat=GROUP["chat"],
                     identifier=GROUP["identifier"])
        self.grants = {"synthetic": direct, GROUP["alias"]: group}

    def attach_image(self, key, name, data=None, mime="image/png"):
        if data is not None:
            write(self.images / name, data, 0o600)
        # Invented provenance ledger, independent of the Messages tables.
        # Attest only an original fixture write with one exclusive claim.
        source = self.images / name
        if source.is_file():
            info = source.stat()
            sec, nsec = divmod(info.st_ctime_ns, 10**9)
            version = f"{info.st_dev}:{info.st_ino}:{sec}:{nsec}"
            self.originals[version] = key if data is not None and version not in self.originals else ""
        path = "~/Library/Messages/Attachments/" + name
        with self.db:
            item = self.db.execute("INSERT INTO attachment(filename,mime_type) VALUES(?,?)", (path, mime)).lastrowid
            self.db.execute("INSERT INTO message_attachment_join SELECT ROWID,? FROM message WHERE guid=?", (item, key))

    def image_tick(self, **options):
        self.now += 100
        # Anonymous, private descriptor for the synthetic broker. Stdout stays status-only.
        with tempfile.TemporaryFile(dir=self.root) as channel:
            env = dict(os.environ, FIXTURE_IMAGES=json.dumps(self.grants), IMAGE_FD=str(channel.fileno()),
                       FIXTURE_ORIGINALS=json.dumps(self.originals), **options)
            result = subprocess.run([OUT / "fixture", str(self.now)], cwd=self.root, env=env,
                                    pass_fds=(channel.fileno(),), capture_output=True, timeout=30)
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b"ready\n", b""))
            channel.seek(0)
            return [json.loads(line) for line in channel]

    def test_images_direct_and_group_through_checked_read(self):
        from dataclasses import replace
        from unittest.mock import patch
        repo = Path(__file__).resolve().parents[3]
        with patch.object(sys, "path", [str(repo), str(repo / "tests"), *sys.path]):
            import test_imessage_chats as fixture
            from aim_next.imessage_images import Grant, ImageInbox
            from aim_next.imessage_intake import Intake
            from aim_next.profile import read_binding
            from tools import imessage_reply_spool

        self.image_setup()
        core = fixture.ChatCase()
        self.addCleanup(core.doCleanups)
        with patch.object(fixture, "ADDRESS", HANDLE):
            core.setUp()
        core.spool = replace(core.spool, root=self.queue.parent, group=self.queue.stat().st_gid)
        core.receiver = core.intake(fixture.RELAY)
        with patch.object(fixture.chats, "_now_ms", lambda: self.now), \
                patch.object(imessage_reply_spool, "_now_ms", lambda: self.now):
            core.scan()
            pending = core.approve(core.chats()[0])
            core.apply(pending)
            self.approve(dict(GROUP, since_ms=pending["at_ms"]))
            self.tick("ready", metadata=True)
            key = self.append(None)
            group = self.append("look", chats=self.group, handle_id=2)
            caption = self.append("look")
            only = self.append(None, chats=self.group, handle_id=2)
            jpeg = subprocess.check_output([OUT / "fixture", "public.jpeg"], cwd=self.root)
            heic = subprocess.check_output([OUT / "fixture", "public.heic"], cwd=self.root)
            self.assertIn(b"Private Marker", jpeg)
            self.attach_image(key, "a", self.png)
            self.attach_image(group, "b", self.png)
            self.attach_image(group, "c", jpeg, "image/jpeg")
            self.attach_image(caption, "d", jpeg, "image/jpeg")
            self.attach_image(caption, "e", self.png)
            self.attach_image(only, "f", heic, "image/heic")
            packets = self.image_tick()
            self.assertEqual([p["guid"] for p in packets], [key, group, caption, only])
            self.assertEqual(self.image_tick(), [])
            self.assertEqual(self.records()[key]["text"], "[Attachment not shown]")
            self.assertEqual(self.records()[group]["text"], "look")
            box = ImageInbox(fixture.ASSISTANT, clock=lambda: self.now)
            box.authorize([Grant("one", "synthetic", hashlib.sha256(HANDLE.encode()).hexdigest(), 1,
                                 self.grants["synthetic"]["since_ms"]),
                           Grant("two", GROUP["alias"], GROUP["digest"], 1, pending["at_ms"])])
            relay = Intake(read_binding(core.profile(fixture.RELAY)), core.spool, image_ticket=box.ticket)
            reader = Intake(read_binding(core.profile(fixture.ASSISTANT)), core.spool, images=box)
            for packet in packets:
                event = packet["guid"]
                self.assertTrue(box.stage(packet))
                relay.receive(event)
                relay.receive(event)
                for _ in range(2):
                    result = reader.read(event)
                    self.assertEqual(result["event"], self.records()[event])
                    sizes = [(int.from_bytes(img.data[16:20], "big"), int.from_bytes(img.data[20:24], "big"))
                             for img in result["images"]]
                    self.assertEqual(sizes, {key: [(1, 1)], group: [(1, 1), (48, 80)],
                                             caption: [(48, 80), (1, 1)], only: [(48, 80)]}[event])
                    for img in result["images"]:
                        self.assertNotIn(b"Private Marker", img.data)
                    self.assertEqual(result["reply_context"]["sender_id"],
                                     "owner" if event in (key, caption) else None)
                    self.assertTrue(result["images"][0].data.startswith(b"\x89PNG"))
                self.assertNotIn("images", core.read_tool(event, ok=True))
                self.assertTrue(reader.process(event)["skipped"])
            self.assertEqual(box.queued_bytes, 0)
            self.tick("ready")
            self.assertEqual(self.records(), {})

    def test_images_recovery_never_upgrades_a_text_reservation(self):
        self.image_setup()
        for route in [(1,), self.group]:
            key = self.append("text", chats=route)
            self.attach_image(key, key, self.png)
            self.tick(None, stop="after_reservation")
            self.assertEqual(self.image_tick(NO_IMAGE_LOOKUP="1"), [])
            self.assertEqual(self.records()[key]["text"], "text")
            self.assertEqual(self.image_tick(NO_IMAGE_LOOKUP="1"), [])

    def test_images_count_limit_and_text_only_rollback(self):
        self.image_setup()
        for route in [(1,), self.group]:
            key = self.append(None, chats=route)
            for i in range(4):
                self.attach_image(key, key + str(i), self.png)
            packet, = self.image_tick()
            self.assertEqual(packet["guid"], key)
            self.assertEqual(len(packet["images"]), 4)
            self.assertEqual(len(packet["sha256"]), 4)
            self.grants, original = {}, self.grants
            off = self.append("rollback", chats=route)
            self.attach_image(off, off, self.png)
            self.assertEqual(self.image_tick(NO_IMAGE_LOOKUP="1"), [])
            self.grants = original
            self.tick("ready")
            self.assertEqual(self.records()[off]["text"], "rollback")
            self.assertEqual(self.image_tick(NO_IMAGE_LOOKUP="1"), [])

    def test_images_opt_in_and_source_guards(self):
        self.image_setup()
        for changes in [dict(generation=2), dict(account="other"), dict(third_party_agreement=False),
                        dict(participants=[]), dict(chat="other"), dict(boundary=1000), dict(since_ms=self.now+5000)]:
            saved = self.grants
            self.grants = {alias: dict(grant, **changes) for alias, grant in saved.items()}
            for route in [(1,), self.group]:
                key = self.append(None, chats=route)
                self.attach_image(key, key, self.png)
            self.assertEqual(self.image_tick(NO_IMAGE_LOOKUP="1"), [])
            self.grants = saved
        excluded = self.append(None)
        self.attach_image(excluded, excluded, self.png)
        self.assertEqual(self.image_tick(EXCLUDED_GUID=excluded, NO_IMAGE_LOOKUP="1"), [])
        self.assertEqual(len(self.records()), 15)
        before = self.records()
        for route in [(3,), (4,), (5,), self.group_chat(chat=OTHER["chat"], identifier="second")]:
            key = self.append(None, chats=route)
            self.attach_image(key, key, self.png)
        for fields in [dict(handle_id=2), dict(is_from_me=1), dict(date_edited=1), dict(date_retracted=1)]:
            key = self.append(None, **fields)
            self.attach_image(key, key, self.png)
        self.db.execute("DELETE FROM chat_handle_join WHERE chat_id=? AND handle_id=2", self.group)
        key = self.append(None, chats=self.group)
        self.attach_image(key, key, self.png)
        self.assertEqual(self.image_tick(METADATA_ONLY="1", NO_IMAGE_LOOKUP="1"), [])
        self.assertEqual(self.records(), before)

    def test_images_require_fresh_approval_after_membership_returns(self):
        self.image_setup()
        self.db.execute("DELETE FROM chat_handle_join WHERE chat_id=? AND handle_id=2", self.group)
        self.db.commit()
        self.assertEqual(self.image_tick(), [])
        self.db.execute("INSERT INTO chat_handle_join VALUES(?,2)", self.group)
        key = self.append(None, chats=self.group)
        self.attach_image(key, key, self.png)
        self.assertEqual(self.image_tick(NO_IMAGE_LOOKUP="1"), [])
        self.approve(dict(GROUP, since_ms=self.now))
        self.grants[GROUP["alias"]].update(since_ms=self.now, token="renewed")
        self.tick("ready")
        key = self.append(None, chats=self.group)
        self.attach_image(key, key, self.png)
        self.assertEqual([p["guid"] for p in self.image_tick()], [key])

    def test_images_text_only_tick_still_observes_membership_loss(self):
        self.image_setup()
        self.db.execute("DELETE FROM chat_handle_join WHERE chat_id=? AND handle_id=2", self.group)
        self.db.commit()
        self.tick("ready", metadata=True)
        self.db.execute("INSERT INTO chat_handle_join VALUES(?,2)", self.group)
        key = self.append("same members again", chats=self.group)
        self.attach_image(key, key, self.png)
        self.assertEqual(self.image_tick(NO_IMAGE_LOOKUP="1"), [])
        self.assertEqual(self.records()[key]["text"], "same members again")

    def test_images_revoke_during_first_decode_stops_batch(self):
        self.image_setup()
        key = self.append("caption")
        for name in ("a", "b"):
            self.attach_image(key, name, self.png)
        self.assertEqual(self.image_tick(REVOKE_DURING_DECODE="1"), [])
        self.assertEqual(self.records()[key]["text"], "caption")

    def test_images_ambiguous_group_never_looks_up_attachments(self):
        self.image_setup()
        self.group_chat(chat=OTHER["chat"], identifier="second")
        key = self.append("first", chats=self.group)
        self.attach_image(key, "one", self.png)
        self.assertEqual(self.image_tick(NO_IMAGE_LOOKUP="1"), [])
        self.assertEqual(self.records()[key]["text"], "first")

    def test_images_shared_file_in_excluded_chat_keeps_only_text(self):
        self.image_setup()
        first = self.append(None)
        other = self.append(None, chats=(4,))
        self.attach_image(first, "shared", self.png)
        self.attach_image(other, "shared")
        self.assertEqual(self.image_tick(), [])
        self.assertEqual(list(self.records()), [first])

    def test_images_alternate_file_spelling_and_replacement_require_provenance(self):
        self.image_setup()
        original = self.append(None)
        other = self.append(None, chats=(4,))
        self.attach_image(original, "original", self.png)
        self.attach_image(other, "./original")
        swapped = self.append(None, chats=self.group)
        self.attach_image(swapped, "replacement", self.png)
        write(self.images / "new", self.png, 0o600)
        os.replace(self.images / "new", self.images / "replacement")
        self.assertEqual(self.image_tick(), [])
        self.assertEqual(set(self.records()), {original, swapped})

    def test_images_byte_and_pixel_boundaries(self):
        self.image_setup()

        def chunk(kind, data):
            return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

        def mono(width, height):
            header = struct.pack(">IIBBBBB", width, height, 1, 0, 0, 0, 0)
            bitmap = bytes((1 + (width + 7) // 8) * height)
            return (self.png[:8] + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(bitmap))
                    + chunk(b"IEND", b""))

        edge = self.append(None)
        self.attach_image(edge, "wide", mono(8192, 1))
        for width, height in [(8193, 1), (8000, 4001)]:
            key = self.append(None, chats=self.group)
            self.attach_image(key, key, mono(width, height))
        self.assertEqual([p["guid"] for p in self.image_tick()], [edge])
        # An ignorable private PNG chunk reaches the byte boundary without
        # making the bitmap or the private output large.
        padding = bytes((8 << 20) - len(self.png) - 12)
        padded = self.png[:-12] + chunk(b"paDd", padding) + self.png[-12:]
        self.assertEqual(len(padded), 8 << 20)
        for count, route in [(2, self.group), (3, (1,))]:
            key = self.append("caption", chats=route)
            self.attach_image(key, key + "a", padded)
            self.attach_image(key, key + "b", padded)
            if count == 3:
                self.attach_image(key, key + "c", self.png)
            packets = self.image_tick()
            self.assertEqual([len(p["images"]) for p in packets], [2] if count == 2 else [])
            self.assertEqual(self.records()[key]["text"], "caption")

    def test_images_refuse_whole_set_keep_caption_or_placeholder(self):
        self.image_setup()
        write(self.images / "valid", self.png, 0o600)
        (self.images / "link").symlink_to(self.images / "valid")
        os.link(self.images / "valid", self.images / "hard")
        write(self.images.parent / "outside", self.png, 0o600)
        (self.images / "dir").symlink_to(self.images.parent)
        with (self.images / "large").open("wb") as output:
            output.truncate(8 * 1024 * 1024 + 1)
        for route in [(1,), self.group]:
            for name, data, mime in [("missing", None, "image/png"), ("../outside", None, "image/png"),
                                     ("dir/outside", None, "image/png"), ("hard", None, "image/png"),
                                     ("link", None, "image/png"), ("large", None, "image/png"),
                                     ("text", b"not an image", "image/png"), ("wrong", self.png, "image/jpeg"),
                                     ("other", self.png, "application/octet-stream")]:
                key = self.append(None, chats=route)
                self.attach_image(key, name, data, mime)
            key = self.append("caption", chats=route)
            self.attach_image(key, key, self.png)
            self.attach_image(key, "missing")
            key = self.append("five", chats=route)
            for i in range(5):
                self.attach_image(key, key + str(i), self.png)
            self.assertEqual(self.image_tick(), [])
        texts = [record["text"] for record in self.records().values()]
        self.assertEqual(texts.count("[Attachment not shown]"), 18)
        self.assertEqual(texts.count("caption"), 2)
        self.assertEqual(texts.count("five"), 2)

    def test_attachment_text_and_placeholder_in_approved_chats(self):
        self.approve(GROUP)
        chat = self.group_chat()
        self.activate()
        placeholder = "[Attachment not shown]"
        expected = {}
        self.assertEqual(len(STREAMS[27:33]), 6)
        for chats, sender in [((1,), 1), (chat, 2)]:
            cases = [
                ("Photo", dict(attachment=True), "Photo"),
                ("A\ufffcB\ufffc!", dict(cache_has_attachments=1), "AB!"),
                ("image\ufffc", {}, "image"),
                ("\ufffcWords\n", dict(attachment=True, attributedBody=STREAMS[6]), "Words\n"),
                (None, dict(cache_has_attachments=1), placeholder),
                ("", dict(attachment=True), placeholder),
                ("\ufffc\ufffc", {}, placeholder),
            ]
            for stream in STREAMS[27:29]:
                cases.append((None, dict(attachment=True, attributedBody=stream), "Look 🐶 here"))
            for stream in STREAMS[29:31]:
                cases.append((None, dict(attributedBody=stream), placeholder))
            for body, fields, text in cases:
                key = self.append(body, chats=chats, handle_id=sender, **fields)
                event = dict(v=1, guid=key, alias="sailor", generation=1, sent_ms=self.now + 1, text=text)
                if chats == chat:
                    event.update(v=2, alias=GROUP["alias"], **{"from": member(MATE)})
                expected[key] = event
        self.tick("ready")
        self.assertEqual(self.records(), expected)
        self.tick("ready", metadata=True)
        self.assertEqual(self.records(), expected)

    def test_attachment_fallback_checks_the_attributed_caption_first(self):
        self.approve(GROUP)
        chat = self.group_chat()
        self.activate()
        expected = {}
        for chats in [(1,), chat]:
            for plain in ["", "\ufffc"]:
                for bad in [STREAMS[27][:-1], b"", STREAMS[31]]:
                    self.append(plain, chats=chats, attachment=True, attributedBody=bad)
                for stream, answer in [(STREAMS[27], "Look 🐶 here"), (STREAMS[30], "[Attachment not shown]")]:
                    key = self.append(plain, chats=chats, attachment=True, attributedBody=stream)
                    expected[key] = answer
            self.append("", chats=chats, attributedBody=STREAMS[0])
        self.tick("ready")
        self.assertEqual({k: v["text"] for k, v in self.records().items()}, expected)

    def test_attachment_flags_never_rescue_unsafe_or_malformed_bodies(self):
        self.approve(GROUP)
        chat = self.group_chat()
        self.activate()
        for chats in [(1,), chat]:
            for text in ["fi\ufffcle:///tmp/x", "\ufffc/secret", "~\ufffc/file", "IMG.\ufffcJPG",
                         "x\0\ufffc", "x" * 16384 + "\ufffc", b"binary"]:
                self.append(text, chats=chats, cache_has_attachments=1, attributedBody=STREAMS[0])
            for archive in [b"", b"unsupported", STREAMS[27][:-1], STREAMS[29] + b"!", b"x" * 16385,
                            *STREAMS[31:33]]:
                self.append(None, chats=chats, attachment=True, attributedBody=archive)
            self.append("caption", chats=chats, attachment=True, attributedBody=b"x" * 16385)
            self.append(None, chats=chats)
            key = self.append("bad utf8", chats=chats, attachment=True)
            self.db.execute("UPDATE message SET text=CAST(x'ff' AS TEXT) WHERE guid=?", (key,))
            self.db.commit()
        self.tick("ready")
        self.assertFalse(self.records())

    def test_attachments_do_not_bypass_eligibility(self):
        self.approve(GROUP)
        chat = self.group_chat()
        self.activate()
        for chats in [(1,), chat]:
            for fields in [dict(is_from_me=1), dict(date_edited=1), dict(date_retracted=1),
                           dict(associated_message_type=2001), dict(is_system_message=1),
                           dict(cache_has_attachments="invalid"), dict(is_audio_message=1)]:
                self.append(chats=chats, attachment=True, **fields)
        self.append(chats=(3,), attachment=True)
        self.append(chats=self.group_chat((1, 2, 99)), cache_has_attachments=1)
        self.tick("ready", metadata=True)
        self.assertFalse(self.records())

    def test_summary_and_attributed_reply(self):
        self.activate()
        one = self.append("Plain reply", message_summary_info=b"opaque")
        two = self.append(None, attributedBody=STREAMS[4], message_summary_info=b"inline")
        three = self.append(None, attributedBody=STREAMS[5])
        four = self.append(None, attributedBody=STREAMS[6])
        five = self.append("unflagged transfer", attributedBody=STREAMS[6])
        self.append(None, attributedBody=STREAMS[5].replace(b"NSString", b"BadClass"))
        self.append(None, attributedBody=STREAMS[4][:-1])
        for fields in [dict(date_edited=1), dict(date_retracted=1), dict(associated_message_type=1),
                       dict(payload_data=b"payload")]:
            self.append(message_summary_info=b"opaque", **fields)
        self.tick("ready")
        self.assertEqual({k: v["text"] for k, v in self.records().items()},
                         {one: "Plain reply", two: "Read the link", three: "Read the link",
                          four: "Read the link", five: "unflagged transfer"})

    def test_small_clock_skew_defers_the_row(self):
        self.activate()
        key = self.append(date=apple(self.now + 101))
        later = self.append()
        self.tick("early", metadata=True)
        self.assertFalse(self.records())
        self.tick("ready")
        self.assertEqual(set(self.records()), {key, later})

    def test_partial_link_and_detector_attributes(self):
        self.activate()
        expected = {}
        for stream, text in zip(STREAMS[7:11], ["Check https://example.invalid soon"] * 2 +
                                ["Remind me tomorrow at 5pm"] * 2):
            expected[self.append(None, attributedBody=stream)] = text
        self.assertEqual(len(expected), 4)
        for stream in STREAMS[11:13]:
            expected[self.append(None, attributedBody=stream)] = "Remind me tomorrow at 5pm"
        for stream in STREAMS[7:9]:
            self.assertEqual(stream[-3:], b"\x01\x05\x86")
            for tail in [b"\x01\x04\x86", b"\x01\x06\x86", b"\x03\x05\x86", b"\x01\x00\x86", b""]:
                self.append(None, attributedBody=stream[:-3] + tail)
        self.tick("ready")
        self.assertEqual({k: v["text"] for k, v in self.records().items()}, expected)

    def test_wal_write_during_publication(self):
        self.assertEqual(self.db.execute("PRAGMA journal_mode=WAL").fetchone()[0], "wal")
        self.append()
        first = guid()
        service = subprocess.Popen([OUT / "fixture", first], cwd=self.root, stdin=subprocess.PIPE,
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE)

        def wait_for(predicate):
            deadline = time.monotonic() + 6
            while not predicate():
                self.assertIsNone(service.poll())
                self.assertLess(time.monotonic(), deadline, "missed file event")
                time.sleep(0.02)

        try:
            public = self.queue / "status.json"
            wait_for(lambda: public.exists() and json.loads(public.read_bytes())["enabled"])
            self.append(guid=first, date=apple(int(time.time() * 1000)))
            wait_for(lambda: first in self.records())
            second = self.append(date=apple(int(time.time() * 1000)))
            service.stdin.write(b"resume\n")
            service.stdin.flush()
            wait_for(lambda: second in self.records())
            self.assertEqual(set(self.records()), {first, second})
            self.configure(enabled=False)
            # The reader can unlink entries between listing and opening them.
            wait_for(lambda: not json.loads(public.read_bytes())["enabled"] and
                     not any(p.stem != "status" for p in self.queue.glob("*.json")))
        finally:
            if service.poll() is None:
                service.terminate()
            self.assertEqual(service.communicate(timeout=5), (b"", b""))

    def test_recover_same_generation_after_expiry(self):
        self.activate()
        one = self.append()
        two = self.append()
        self.tick("lapsed", delta=90_000)
        self.assertEqual(set(self.records()), {one, two})
        self.assertEqual(json.loads((self.queue / "status.json").read_bytes()),
                         dict(enabled=True, generation=1, expires_ms=self.now + 90_000))
        self.tick("ready", metadata=True)

    def test_transient_busy_keeps_original_expiry(self):
        self.activate()
        key = self.append()
        lease = (self.queue / "status.json").read_bytes()
        self.db.execute("BEGIN EXCLUSIVE")
        try:
            self.tick("busy")
        finally:
            self.db.rollback()
        self.assertEqual((self.queue / "status.json").read_bytes(), lease)
        self.tick("ready")
        self.assertEqual(set(self.records()), {key})

    def test_read_only_source_modes(self):
        self.source.chmod(0o644)
        self.activate()
        self.source.chmod(0o664)
        self.tick("unsafePath", disabled=True)

    def test_source_acl_is_deny_only(self):
        # Add no new rights. The test owner already has read access.
        try:
            subprocess.run(["/bin/chmod", "+a", "everyone deny delete", self.source], check=True)
            self.activate()
            subprocess.run(["/bin/chmod", "+a", "user:" + self.source.owner() + " allow read",
                            self.source], check=True)
            self.tick("unsafePath", disabled=True)
        finally:
            subprocess.run(["/bin/chmod", "-N", self.source], check=True)

    def test_busy_never_extends_a_stale_lease(self):
        self.activate()
        self.db.execute("BEGIN EXCLUSIVE")
        try:
            self.tick("busy")
            grant = (self.queue / "status.json").read_bytes()
            self.tick("busy", delta=90_000)
            self.assertEqual((self.queue / "status.json").read_bytes(), grant)
        finally:
            self.db.rollback()
        self.tick("lapsed")

    def test_malformed_text_and_archive(self):
        self.activate()
        stream = STREAMS[0]
        for bad in [b"", b"\xff", b"bplist00", b"prefix" + stream, stream[:-1], stream + b"junk",
                    stream.replace(b"NSObject", b"BadClass"), stream.replace(b"Eau", b"\xffau"),
                    stream.replace(b"NSDictionary", b"OtherPayload"), b"x" * 20000]:
            self.append(None, attributedBody=bad)
        for bad in ["", " \t\n", "a\0b", "im\ufffcage.jpg", "IMG 0001.JPG", "/fake/file",
                    "file:///foo.txt", "~/file", "x" * 16385, b"binary"]:
            self.append(bad, attributedBody=stream)
        self.tick("ready")
        self.assertFalse(self.records())

    def test_record_byte_limit(self):
        self.activate()
        key = guid()
        stub = dict(v=1, guid=key, alias="sailor", generation=1, sent_ms=self.now + 1, text="")
        size = 16384 - len(encoded(stub))
        self.append("x" * size, guid=key)
        self.append("x" * (size + 1))
        self.append("\n" * 9000)
        self.append('"\\' * 6000)
        self.tick("invalidRecord")
        self.assertEqual(set(self.records()), {key})
        self.assertEqual((self.queue / (key + ".json")).stat().st_size, 16384)
        self.tick("ready")
        self.assertEqual(len(self.records()), 1)

    def test_very_large_body_does_not_stall_new_messages(self):
        self.activate()
        self.append("x" * 400000)
        self.append(None, attributedBody=b"x" * 400000)
        key = self.append()
        self.tick("ready")
        self.assertEqual(set(self.records()), {key})

    def test_wal_missing_sidecars_fails_closed(self):
        self.assertEqual(self.db.execute("PRAGMA journal_mode=WAL").fetchone()[0], "wal")
        self.assertEqual(list(self.source.parent.iterdir()), [self.source])
        self.tick("access", metadata=True, disabled=True)
        self.assertEqual(list(self.source.parent.iterdir()), [self.source])

    def test_wal_commit_and_read_only(self):
        self.assertEqual(self.db.execute("PRAGMA journal_mode=WAL").fetchone()[0], "wal")
        self.append()  # Initialize real WAL and SHM files via the synthetic writer.
        self.activate()
        key = self.append()
        before = [p.read_bytes() for p in (self.source, Path(str(self.source) + "-wal"))]
        self.tick("ready")
        self.tick("ready")
        self.assertEqual(set(self.records()), {key})
        self.assertEqual(before, [p.read_bytes() for p in (self.source, Path(str(self.source) + "-wal"))])

    def test_conflict_and_matching_receipt(self):
        self.activate()
        sent = apple(self.now + 1)
        one = self.append()
        two = self.append()
        self.tick("ready")
        original = self.queue / (one + ".json")
        inode = original.stat().st_ino
        self.append(guid=one, date=sent)
        self.append("different", guid=one)
        self.tick("conflict")
        self.assertEqual(self.records()[one]["text"], SECRET)
        self.assertEqual(original.stat().st_ino, inode)
        self.assertEqual(self.ledger("SELECT guid FROM events WHERE conflict=1"), [(one,)])
        other = guid()
        write(self.acks / other, other.encode())
        write(self.acks / one, two.encode())
        self.tick("invalidReceipt")
        self.assertEqual(set(self.records()), {one, two})
        write(self.acks / one, one.encode())
        self.tick("ready")
        self.append(guid=one, date=sent)
        self.tick("ready")
        self.assertEqual(set(self.records()), {two})
        self.assertTrue((self.acks / one).exists())
        self.assertEqual(self.ledger("SELECT guid FROM events WHERE pending=1"), [(two,)])

    def test_stale_receipt_cannot_erase_future_event(self):
        self.activate()
        key = guid()
        path = self.acks / key
        write(path, key.encode())
        self.append(guid=key)
        self.tick("invalidReceipt")
        self.tick("invalidReceipt")
        self.assertEqual(set(self.records()), {key})
        replacement = self.acks / "new"
        write(replacement, key.encode())
        replacement.replace(path)
        self.tick("ready")
        self.assertFalse(self.records())

    def test_capacity_and_resume(self):
        self.activate()
        ids = [self.append() for _ in range(129)]
        self.tick("ready")
        self.tick("ready")
        for _ in range(3):
            write(self.queue / (".writing-" + guid()), b"partial", 0o600)
        self.tick("full")
        self.assertEqual(set(self.records()), set(ids[:-1]))
        write(self.acks / ids[0], ids[0].encode())
        self.tick("ready")
        self.assertEqual(set(self.records()), set(ids[1:]))

    def test_expiry_even_after_lease_loss(self):
        self.activate()
        key = self.append()
        self.tick("ready")
        self.tick("lapsed", delta=DAY - 100)
        self.assertIn(key, self.records())
        self.tick("expired", delta=1)
        self.assertFalse(self.records())
        self.assertEqual(self.ledger("SELECT pending FROM events"), [(0,)])

    def test_expiry_without_policy_or_source(self):
        self.activate()
        key = self.append()
        self.tick("ready")
        (self.private / "policy.json").unlink()
        self.source.unlink()
        self.tick("invalidPolicy", delta=DAY - 100, disabled=True)
        self.assertIn(key, self.records())
        self.tick("invalidPolicy", delta=1, disabled=True, expired=key)
        self.assertFalse(self.records())
        self.assertEqual(self.ledger("SELECT pending FROM events"), [(0,)])

    def test_unsafe_expired_file_does_not_preserve_other_replies(self):
        self.activate()
        first, second = sorted([self.append(), self.append()])
        self.tick("ready")
        unsafe = self.queue / (first + ".json")
        target = self.root / "untouched"
        unsafe.rename(target)
        unsafe.symlink_to(target)
        self.tick("unsafePath", delta=DAY, disabled=True, expired=second)
        self.assertTrue(unsafe.is_symlink() and target.is_file())
        self.assertEqual(self.ledger("SELECT guid FROM events WHERE pending=1"), [(first,)])
        unsafe.unlink()
        target.rename(unsafe)
        self.tick("expired", disabled=True)
        self.assertFalse(self.records())

    def test_expiry_with_unsafe_policy_and_receipts(self):
        self.activate()
        key = self.append()
        self.tick("ready")
        (self.private / "policy.json").chmod(0o644)
        self.acks.chmod(0o2770)
        partial = self.queue / (".writing-" + guid())
        write(partial, b"interrupted", 0o600)
        self.tick("unsafePath", delta=DAY, disabled=True, expired=key)
        self.assertFalse(partial.exists())
        self.assertFalse(self.records())

    def test_short_run_cannot_cover_whole_string(self):
        self.activate()
        original = STREAMS[0]
        short = original.replace(b"\x86\x84\x02iI\x01\x0e", b"\x86\x84\x02iI\x01\x01")
        self.assertNotEqual(short, original)
        self.append(None, attributedBody=short)
        ok = self.append(None, attributedBody=original)
        self.tick("ready")
        self.assertEqual(set(self.records()), {ok})

    def test_missing_attribute_pair(self):
        self.activate()
        self.append(None, attributedBody=STREAMS[0][:-3] + bytes.fromhex("01 92 86 86 86 86 86"))
        self.tick("ready")
        self.assertFalse(self.records())

    def test_attribute_pair_boundaries(self):
        self.activate()
        # One valid key and value. Preserve outer terminators while corrupting
        # the count, class, type, size, scalar or a reference.
        original = STREAMS[4]
        prefix = original[:original.index(b"\x01\x92\x84\x96\x96\x1d")]
        key = b"\x92\x84\x96\x96\x1d__kIMMessagePartAttributeName\x86"
        value = original[len(prefix) + 1 + len(key):-2]
        self.assertEqual(original, prefix + b"\x01" + key + value + b"\x86\x86")
        for fields in [
            b"\x00" + key + value, b"\x02" + key + value, b"\x01" + key,
            b"\x01" + value + key, b"\x01" + key + b"\x92\xff",
            b"\x01\x92\x99" + value, b"\x01" + key + b"\x92\x98",
            b"\x01" + key + value.replace(b"NSNumber", b"BadClass"),
            b"\x01" + key.replace(b"\x1d", b"\x1c") + value,
            b"\x01" + key + value[:-2] + b"\x86", b"\x01" + key + value + b"\x86",
            b"\x02" + key + value + b"\x92\x99\x92\x9a",  # Duplicate key.
        ]:
            self.append(None, attributedBody=prefix + fields + b"\x86\x86")
        reference = STREAMS[8].replace(b"\x92\x99\x92\x9a", b"\x92\x99\x92\xff")
        self.assertNotEqual(reference, STREAMS[8])
        self.append(None, attributedBody=reference)
        self.tick("ready")
        self.assertFalse(self.records())

    def test_truncated_pair_with_closing_markers(self):
        self.activate()
        original = STREAMS[4]
        start = original.index(b"\x92\x84\x96\x96\x1d")
        # Reattach the two outer closing markers after every incomplete prefix.
        for end in range(start, len(original) - 2):
            self.append(None, attributedBody=original[:end] + b"\x86\x86")
        last = self.append(None, attributedBody=original)
        for _ in range(0, len(original) - 2 - start + 1, 64):
            self.tick("ready")
        self.assertEqual(set(self.records()), {last})

    def test_valid_attribute_pairs_and_references(self):
        self.activate()
        keys = {self.append(None, attributedBody=s) for s in STREAMS[13:17]}
        self.assertEqual(len(keys), 4)
        self.tick("ready")
        self.assertEqual({k: v["text"] for k, v in self.records().items()},
                         {k: "Meet tomorrow" for k in keys})

    def character_field(self):
        # Locate Flag's c encoding and skip the shared type reference.
        stream = STREAMS[14]
        offset = stream.index(b"\x84\x01c") + 4
        self.assertEqual(stream[offset:offset + 2], b"\x01\x86")
        return stream[:offset], stream[offset + 1:]

    def test_character_is_one_raw_byte(self):
        self.activate()
        prefix, suffix = self.character_field()
        expected = {}
        for byte in (0, 1, 0x81, 0x82, 0x83, 0x86, 0x87, 0xff):
            key = self.append(None, attributedBody=prefix + bytes([byte]) + suffix)
            expected[key] = "Meet tomorrow"
        self.tick("ready")
        self.assertEqual({k: v["text"] for k, v in self.records().items()}, expected)

    def test_extra_character_bytes(self):
        self.activate()
        prefix, suffix = self.character_field()
        for payload in (b"", b"\x81\x00\x00", b"\x82\x00\x00\x00\x00"):
            self.append(None, attributedBody=prefix + payload + suffix)
        self.tick("ready")
        self.assertFalse(self.records())

    def test_wide_integer_attributes(self):
        self.activate()
        # Both signs, mutable and immutable, covering the entire text or only the second run.
        keys = {self.append(None, attributedBody=s) for s in STREAMS[17:25]}
        self.assertEqual(len(keys), 8)
        self.tick("ready")
        self.assertEqual({k: v["text"] for k, v in self.records().items()},
                         {k: "Meet tomorrow" for k in keys})

    def test_unsigned_integer_attributes(self):
        self.activate()
        keys = {self.append(None, attributedBody=s) for s in STREAMS[25:27]}
        self.assertEqual(len(keys), 2)
        self.tick("ready")
        self.assertEqual({k: v["text"] for k, v in self.records().items()},
                         {k: "Meet tomorrow" for k in keys})

    def test_invalid_wide_integer_framing(self):
        self.activate()
        original = STREAMS[17]
        payload = (5_000_000_000).to_bytes(8, "little")
        suffix = b"\x87" + payload + b"\x86\x86\x86"
        self.assertTrue(original.endswith(suffix))
        prefix = original[:-len(suffix)]
        # The same outer markers cannot complete a partial scalar, a longer
        # scalar, or an eight-byte integer tagged as a different type.
        for width in range(8):
            self.append(None, attributedBody=prefix + b"\x87" + payload[:width] + b"\x86\x86\x86")
        self.append(None, attributedBody=prefix + b"\x87\x00" + suffix[1:])
        wrong = prefix.replace(b"\x84\x01q", b"\x84\x01d")
        self.assertNotEqual(wrong, prefix)
        self.append(None, attributedBody=wrong + suffix)
        self.tick("ready")
        self.assertFalse(self.records())

    def test_relative_paths_and_audio_filenames(self):
        self.activate()
        for name in ["Photos/IMG_001.JPG", "../private/voice.m4a", "recording.aac",
                     "Music/track.FLAC", "voice.opus", "Album/Photo 1.heic", r"Photos\IMG_002.jpg"]:
            self.append(name)
        key = self.append("See example.com")
        self.tick("ready")
        self.assertEqual(set(self.records()), {key})

    def test_crash_before_cursor_commit(self):
        self.activate()
        key = self.append()
        self.tick("ready")
        path = self.queue / (key + ".json")
        original = path.read_bytes()
        for lost in (False, True):
            # Simulate restart after reserving the ID with and without the rename.
            if lost:
                path.unlink()
            db = sqlite3.connect(self.private / "state.sqlite3")
            state = json.loads(db.execute("SELECT value FROM state").fetchone()[0])
            state.update(cursor=0, high=0)
            db.execute("UPDATE state SET value=?", (json.dumps(state),))
            db.commit()
            db.close()
            orphan = self.queue / (".writing-" + guid())
            write(orphan, b"partial", 0o600)
            self.tick("ready")
            self.assertFalse(orphan.exists())
            self.assertEqual(path.read_bytes(), original)
            self.assertEqual(self.ledger("SELECT count(*) FROM events"), [(1,)])

    def test_replacement(self):
        self.activate()
        self.db.close()
        saved = self.source.with_suffix(".old")
        self.source.rename(saved)
        shutil.copy(saved, self.source)
        self.tick("replacedStore", disabled=True)
        self.tick("staleConsent", disabled=True)

    def test_cursor_regression(self):
        self.append()
        self.activate()
        self.db.execute("DELETE FROM message")
        self.db.commit()
        self.tick("cursorRegression", disabled=True)

    def test_unsupported_rowid(self):
        self.db.execute("ALTER TABLE message RENAME COLUMN ROWID TO original_id")
        self.db.execute("ALTER TABLE message ADD COLUMN ROWID INTEGER")
        self.db.commit()
        self.tick("unsupportedSchema", metadata=True, disabled=True)

    def test_schema(self):
        self.db.execute("ALTER TABLE message RENAME COLUMN date_retracted TO unknown")
        self.tick("unsupportedSchema", metadata=True, disabled=True)

    def test_identity_and_fresh_consent(self):
        self.activate()
        self.append()
        self.configure(account="not-the-account")
        self.tick("changedIdentity", metadata=True, disabled=True)
        self.configure(account=ACCOUNT)
        self.tick("staleConsent", metadata=True, disabled=True)
        self.configure(generation=2)
        self.activate()
        self.append()
        self.tick("lapsed", delta=90000)
        self.configure(generation=3)
        self.activate()

    def test_permissions_and_symlinks(self):
        self.activate()
        self.append()
        self.source.chmod(0)
        self.tick("unsafePath", disabled=True)
        self.source.chmod(0o600)
        self.tick("staleConsent", disabled=True)
        self.configure(generation=2)
        self.activate()
        saved = self.source.with_suffix(".old")
        self.source.rename(saved)
        self.source.symlink_to(saved)
        self.tick("unsafePath", disabled=True)
        self.assertFalse(self.records())

    def test_spool_link_and_unsafe_policy(self):
        self.activate()
        key = self.append()
        link = self.queue / (key + ".json")
        link.symlink_to(self.private / "policy.json")
        self.tick("conflict", disabled=True)
        self.assertTrue(link.is_symlink())
        self.assertEqual((self.private / "policy.json").read_bytes(), encoded(self.policy))
        link.unlink()
        self.configure(generation=2)
        (self.private / "policy.json").chmod(0o640)
        self.tick("unsafePath", disabled=True)

    def test_unsafe_receipt_directory_revokes_lease(self):
        self.activate()
        self.append()
        self.acks.chmod(0o2770)
        self.tick("unsafePath", disabled=True)
        self.assertFalse(self.records())

    def test_unsafe_ack_and_payload(self):
        self.activate()
        key = self.append()
        self.tick("ready")
        write(self.acks / key, key.encode(), 0o644)
        self.tick("unsafePath", disabled=True)
        self.assertIn(key, self.records())
        (self.acks / key).unlink()
        self.configure(generation=2)
        self.activate()
        key = self.append()
        self.tick("ready")
        write(self.queue / (key + ".json"), b" " * 16385)
        self.tick("unsafePath", disabled=True)

    def test_permission_loss_and_no_backfill(self):
        self.activate()
        self.source.unlink()
        self.tick("access", disabled=True)
        self.assertFalse(self.source.exists())

    def test_expired_lease_still_requires_the_original_store(self):
        self.activate()
        self.source.unlink()
        self.tick("access", delta=90000, metadata=True, disabled=True)
        self.assertFalse(self.source.exists())

    def test_private_policy_and_paths(self):
        raw = encoded(self.policy)
        write(self.private / "policy.json", b'{"enabled":false,' + raw[1:], 0o600)
        self.tick("invalidPolicy", disabled=True)
        self.configure(alias=HANDLE)
        self.tick("invalidPolicy", disabled=True)
        self.configure(alias="sailor")
        self.queue.chmod(0o2770)
        self.tick("unsafePath")
        self.assertFalse(self.records())

    def checkpoint(self):
        return json.loads(self.ledger("SELECT value FROM state")[0][0])

    def grant(self):
        return json.loads((self.queue / "status.json").read_bytes())

    def stamps(self):
        return {p.stem: (p.stat().st_ino, p.stat().st_mtime_ns, p.read_bytes())
                for p in self.queue.glob("*.json") if p.stem != "status"}

    def assert_stopped(self, code):
        first = dict(code=code, at_ms=self.now)
        for attempt in range(3):
            if attempt:
                self.tick("staleConsent", metadata=True, disabled=True)
            state = self.checkpoint()
            self.assertFalse(state["active"])
            self.assertNotIn("renewal", state)
            self.assertEqual(state["first_fault"], first)
            self.assertEqual(json.loads((self.private / "status.json").read_bytes())["first_fault"], first)
            self.assertFalse(self.records())

    def test_unavailable_ledger_retains_first_fault_across_two_restarts(self):
        self.activate()
        self.append()
        ledger = self.private / "state.sqlite3"
        ledger.chmod(0o644)
        first = dict(code="unsafePath", at_ms=self.now + 100)
        self.tick("unsafePath", metadata=True, disabled=True, offline_first=first)
        ledger.chmod(0o600)
        for _ in range(2):
            self.tick("staleConsent", metadata=True, disabled=True)
            state = self.checkpoint()
            self.assertFalse(state["active"])
            self.assertEqual(state["first_fault"], first)
            self.assertEqual(json.loads((self.private / "status.json").read_bytes())["first_fault"], first)
            self.assertFalse(self.records())
        self.configure(generation=2)
        self.activate()
        self.assertNotIn("first_fault", self.checkpoint())

    def interrupt_enrollment(self, *, pause=False):
        self.configure(generation=6)
        self.activate()
        if pause:
            self.configure(enabled=False)
            self.tick("paused", metadata=True, disabled=True)
            self.assertEqual(self.checkpoint()["first_fault"], dict(code="paused", at_ms=self.now))
        ledger = self.private / "state.sqlite3"
        older = ledger.read_bytes()
        self.configure(generation=7, enabled=True)
        self.tick(None, stop="after_activation_save", metadata=True)
        self.assertEqual(self.checkpoint()["generation"], 7)
        self.assertEqual(self.grant()["generation"], 6)
        self.assertFalse(self.grant()["enabled"])
        self.append()
        return ledger, older

    def check_interrupted_pause(self, *, offline=False, replaced=False):
        ledger, _ = self.interrupt_enrollment(pause=True)
        activation = self.checkpoint()["activation"]
        first = dict(code="unsafePath" if offline else "staleConsent", at_ms=self.now + 100)
        if offline:
            ledger.chmod(0o644)
            for _ in range(2):
                self.tick("unsafePath", metadata=True, disabled=True, offline_first=first)
            ledger.chmod(0o600)
        if replaced:
            ledger.unlink()
        for _ in range(3):
            self.tick("staleConsent", metadata=True, disabled=True)
            state = self.checkpoint()
            self.assertEqual(state["generation"], 7)
            self.assertEqual(self.grant()["generation"], 7)
            self.assertFalse(state["active"])
            self.assertEqual(state["first_fault"], first)
            self.assertGreater(first["at_ms"], activation)
            self.assertFalse(self.records())
        self.configure(generation=8)
        self.activate()
        self.assertNotIn("first_fault", self.checkpoint())

    def test_interrupted_paused_enrollment(self):
        self.check_interrupted_pause()

    def test_interrupted_paused_enrollment_offline(self):
        self.check_interrupted_pause(offline=True)

    def test_interrupted_paused_enrollment_lost_checkpoint(self):
        self.check_interrupted_pause(replaced=True)

    def test_interrupted_paused_enrollment_replaced_after_outage(self):
        self.check_interrupted_pause(offline=True, replaced=True)

    def check_revocation_with_unsafe_share(self, *, restore_before, reject_write=False, lose_health=False):
        ledger, older = self.interrupt_enrollment(pause=True)
        if restore_before:
            write(ledger, older, 0o600)
        elif not reject_write:
            ledger.unlink()
        if reject_write:
            db = sqlite3.connect(ledger)
            try:
                if not restore_before:
                    db.execute("DELETE FROM state")
                db.execute("CREATE TRIGGER refuse BEFORE INSERT ON state BEGIN SELECT RAISE(FAIL, 'blocked'); END")
                db.commit()
            finally:
                db.close()

        self.queue.chmod(0o2770)
        first = dict(code="unsafePath", at_ms=self.now + 100)
        for _ in range(2):
            self.tick("unsafePath", metadata=True, offline_first=first)
            self.assertEqual(self.grant()["generation"], 6)
            self.assertFalse(self.grant()["enabled"])
            if reject_write:
                if restore_before:
                    self.assertEqual(self.checkpoint()["generation"], 6)
                else:
                    self.assertEqual(self.ledger("SELECT value FROM state"), [])
            else:
                state = self.checkpoint()
                self.assertEqual(state["generation"], 7)
                self.assertFalse(state["active"])
                self.assertEqual(state["first_fault"], first)
        if lose_health:
            (self.private / "status.json").unlink()
        else:
            # Discard even a successful repair. Private health must suffice.
            write(ledger, older, 0o600)
        self.queue.chmod(0o2750)
        for _ in range(2):
            self.tick("staleConsent", metadata=True, disabled=True)
            self.assertEqual(self.grant()["generation"], 7)
            state = self.checkpoint()
            self.assertEqual(state["generation"], 7)
            self.assertFalse(state["active"])
            self.assertEqual(state["first_fault"], first)
            self.assertFalse(self.records())
        self.configure(generation=8)
        self.activate()

    def test_unsafe_share_older_checkpoint_before_stop(self):
        self.check_revocation_with_unsafe_share(restore_before=True)

    def test_unsafe_share_missing_checkpoint_restored_after_stop(self):
        self.check_revocation_with_unsafe_share(restore_before=False)

    def test_unsafe_share_older_checkpoint_rejects_stop(self):
        self.check_revocation_with_unsafe_share(restore_before=True, reject_write=True)

    def test_unsafe_share_empty_checkpoint_rejects_stop(self):
        self.check_revocation_with_unsafe_share(restore_before=False, reject_write=True)

    def test_unsafe_share_repaired_checkpoint_without_health(self):
        self.check_revocation_with_unsafe_share(restore_before=False, lose_health=True)

    def test_newer_private_stop_fences_older_checkpoint_and_grant(self):
        self.configure(generation=6)
        self.activate()
        ledger = self.private / "state.sqlite3"
        prior = ledger.read_bytes()
        self.configure(generation=7)
        self.tick(None, stop="after_activation_save", metadata=True)
        ledger.chmod(0o644)
        self.queue.chmod(0o2770)
        first = dict(code="unsafePath", at_ms=self.now + 100)
        self.tick("unsafePath", metadata=True, offline_first=first)
        self.queue.chmod(0o2750)
        write(ledger, prior, 0o600)
        self.append()
        self.tick("staleConsent", metadata=True, disabled=True)
        self.assertEqual(self.checkpoint()["generation"], 7)
        self.assertEqual(self.checkpoint()["first_fault"], first)
        self.assertFalse(self.records())
        self.configure(generation=8)
        self.activate()

    def test_unknown_fault_scope_stops_without_transplanting_a_diagnostic(self):
        self.configure(generation=7)
        self.activate()
        self.append()
        ledger = self.private / "state.sqlite3"
        policy = self.private / "policy.json"
        ledger.chmod(0o644)
        policy.chmod(0o644)
        self.queue.chmod(0o2770)
        self.tick("unsafePath", metadata=True, offline_scope=0,
                  offline_first=dict(code="unsafePath", at_ms=self.now + 100))
        ledger.chmod(0o600)
        policy.chmod(0o600)
        self.queue.chmod(0o2750)
        self.assertTrue(self.grant()["enabled"])
        self.tick("staleConsent", metadata=True, disabled=True)
        self.assert_stopped("staleConsent")

    def test_old_health_does_not_reappear_during_busy_successor(self):
        self.configure(generation=6, enabled=False)
        self.tick("paused", metadata=True, disabled=True)
        private = self.private / "status.json"
        old = private.read_bytes()
        self.configure(generation=7, enabled=True)
        self.tick("activated", delta=0, metadata=True)
        write(private, old, 0o600)
        self.db.execute("BEGIN EXCLUSIVE")
        try:
            self.tick("busy", metadata=True)
            self.assertTrue(self.grant()["enabled"])
        finally:
            self.db.rollback()
        self.tick("ready")
        self.assertNotIn("first_fault", self.checkpoint())

    def test_unavailable_ledger_prior_grant_without_a_fault_report(self):
        ledger, _ = self.interrupt_enrollment()
        ledger.unlink()
        self.tick("staleConsent", metadata=True, disabled=True)
        self.assertEqual(self.checkpoint()["generation"], 7)
        self.assert_stopped("staleConsent")
        self.configure(generation=8)
        self.activate()

    def check_interrupted_enrollment(self, *, block_revocation=False):
        ledger, _ = self.interrupt_enrollment()
        ledger.chmod(0o644)
        if block_revocation:
            self.queue.chmod(0o2770)
        first = dict(code="unsafePath", at_ms=self.now + 100)
        self.tick("unsafePath", metadata=True, disabled=True, offline_first=first)
        revoked = self.grant()["generation"]
        self.queue.chmod(0o2750)
        ledger.unlink()
        for _ in range(2):
            self.tick("staleConsent", metadata=True, disabled=True)
            state = self.checkpoint()
            self.assertEqual(state["generation"], 7)
            self.assertEqual(state["first_fault"], first)
            self.assertFalse(state["active"])
            self.assertFalse(self.records())
        self.assertEqual(revoked, 6 if block_revocation else 7)
        self.configure(generation=8)
        self.activate()
        self.assertNotIn("first_fault", self.checkpoint())

    def test_unavailable_ledger_prior_grant_behind_policy(self):
        self.check_interrupted_enrollment()

    def test_unavailable_ledger_prior_grant_and_blocked_revocation(self):
        self.check_interrupted_enrollment(block_revocation=True)

    def check_replaced_ledger(self, *, lose_lease=False, invalid_lease=False):
        self.configure(generation=7)
        self.activate()
        ledger = self.private / "state.sqlite3"
        ledger.chmod(0o644)
        public = self.queue / "status.json"
        if invalid_lease:
            write(public, encoded(dict(self.grant(), generation=0)))
        first = dict(code="unsafePath", at_ms=self.now + 100)
        self.tick("unsafePath", metadata=True, disabled=True, offline_first=first)
        self.assertEqual(self.grant()["generation"], 7)
        # A replacement ledger must not make the original policy look fresh.
        ledger.unlink()
        if lose_lease:
            public.unlink()
        self.tick("staleConsent", metadata=True, disabled=True)
        self.assertEqual(self.checkpoint()["first_fault"], first)
        self.assertEqual(self.grant()["generation"], 7)
        self.configure(generation=8)
        self.activate()

    def test_unavailable_ledger_does_not_lower_revoked_generation(self):
        self.check_replaced_ledger()

    def test_unavailable_ledger_replacement_without_a_lease_is_not_fresh_consent(self):
        self.check_replaced_ledger(lose_lease=True)

    def test_unavailable_ledger_rejects_invalid_lease_generation(self):
        self.check_replaced_ledger(invalid_lease=True)

    def test_unavailable_ledger_and_spool_cannot_revive_old_grant(self):
        self.activate()
        self.append()
        self.tick(None, stop="before_publish")
        ledger = self.private / "state.sqlite3"
        ledger.chmod(0o644)
        self.queue.chmod(0o2770)
        first = dict(code="unsafePath", at_ms=self.now + 100)
        for _ in range(2):
            self.tick("unsafePath", metadata=True, offline_first=first)
        self.assertTrue(self.grant()["enabled"])  # Neither safe revocation path was available.
        ledger.chmod(0o600)
        self.queue.chmod(0o2750)
        self.tick("staleConsent", metadata=True, disabled=True)
        self.assertEqual(self.checkpoint()["first_fault"], first)
        self.assertNotIn("renewal", self.checkpoint())
        self.assertFalse(self.records())

    def test_unavailable_ledger_does_not_overwrite_prior_fault(self):
        self.activate()
        self.configure(alias="changed")
        self.tick("changedIdentity", metadata=True, disabled=True)
        first = dict(code="changedIdentity", at_ms=self.now)
        ledger = self.private / "state.sqlite3"
        ledger.chmod(0o644)
        self.tick("unsafePath", metadata=True, disabled=True, offline_first=first)
        ledger.chmod(0o600)
        self.configure(enabled=False)
        self.tick("paused", metadata=True, disabled=True)
        self.assertEqual(self.checkpoint()["first_fault"], first)

    def test_unavailable_ledger_write_reconciles_before_busy_reenrollment(self):
        self.activate()
        db = sqlite3.connect(self.private / "state.sqlite3")
        self.addCleanup(db.close)
        db.execute("CREATE TRIGGER refuse BEFORE INSERT ON state BEGIN SELECT RAISE(FAIL, 'blocked'); END")
        self.configure(alias="changed")
        first = dict(code="changedIdentity", at_ms=self.now + 100)
        self.tick("changedIdentity", metadata=True, disabled=True, offline_first=first)
        self.assertTrue(self.checkpoint()["active"])
        db.execute("DROP TRIGGER refuse")
        self.configure(generation=2)
        self.db.execute("BEGIN EXCLUSIVE")
        try:
            self.tick("busy", metadata=True, disabled=True)
            self.assertFalse(self.checkpoint()["active"])
            self.assertEqual(self.checkpoint()["first_fault"], first)
        finally:
            self.db.rollback()
        self.activate()
        self.assertNotIn("first_fault", self.checkpoint())

    def test_unavailable_ledger_rejects_arbitrary_diagnostics(self):
        self.activate()
        forged = dict(code=SECRET, at_ms=self.now)
        write(self.private / "status.json", encoded(dict(fault_generation=1, first_fault=forged)), 0o600)
        ledger = self.private / "state.sqlite3"
        ledger.chmod(0o644)
        first = dict(code="unsafePath", at_ms=self.now + 100)
        self.tick("unsafePath", metadata=True, disabled=True, offline_first=first)
        ledger.chmod(0o600)
        self.tick("staleConsent", metadata=True, disabled=True)
        self.assertEqual(self.checkpoint()["first_fault"], first)

    def test_lapse_choice_required_when_enabled(self):
        del self.policy["lapse"]
        self.configure()
        self.tick("invalidPolicy", metadata=True, disabled=True)
        self.configure(enabled=False)
        self.tick("paused", metadata=True, disabled=True)
        self.configure(enabled=True, generation=2, lapse="auto")
        self.tick("invalidPolicy", metadata=True, disabled=True)
        self.configure(lapse="skip")
        self.activate()
        self.assertNotIn("first_fault", self.checkpoint())

    def test_pause_retains_first_fault_until_reenrollment(self):
        self.activate()
        self.append()
        self.tick(None, stop="after_publish")
        self.configure(enabled=False)
        self.tick("paused", metadata=True, disabled=True)
        self.configure(enabled=True)
        self.assert_stopped("paused")
        self.configure(generation=2)
        self.activate()
        self.assertNotIn("first_fault", self.checkpoint())

    def test_lapse_choice_is_consent(self):
        self.activate()
        self.append()
        self.configure(lapse="skip")
        self.tick("changedIdentity", delta=90_000, metadata=True, disabled=True)
        self.configure(lapse="catch-up")
        self.assert_stopped("changedIdentity")

    def test_inflight_high_water_cannot_regress(self):
        self.activate()
        self.append()
        self.tick(None, stop="before_publish")
        self.db.execute("DELETE FROM message")
        self.db.commit()
        self.tick("cursorRegression", delta=90_000, metadata=True, disabled=True)
        self.assert_stopped("cursorRegression")

    def test_lapse_does_not_authorize_a_replacement_store(self):
        self.activate()
        self.append()
        self.db.close()
        saved = self.source.with_suffix(".old")
        self.source.rename(saved)
        shutil.copy(saved, self.source)
        self.tick("replacedStore", delta=90_000, metadata=True, disabled=True)
        self.assert_stopped("replacedStore")

    def test_new_deadline_is_still_enforced(self):
        self.activate()
        self.append()
        self.tick("staleConsent", finish=90_000, metadata=True, disabled=True)
        self.assert_stopped("staleConsent")

    def test_no_republish_after_receipt_during_interrupted_lapse(self):
        self.activate()
        first = self.append()
        second = self.append(date=apple(self.now + 2))
        self.tick(None, delta=90_000, stop="after_event")
        self.assertEqual(set(self.records()), {first})
        write(self.acks / first, first.encode())
        self.tick(None, stop="before_publish")
        self.assertFalse(self.records())
        self.tick("lapsed")
        self.assertEqual(set(self.records()), {second})
        self.assertEqual(self.ledger("SELECT guid FROM events WHERE pending=0"), [(first,)])

    def test_skip_boundary_survives_publish_and_restart(self):
        self.configure(lapse="skip")
        self.activate()
        self.append()
        self.tick("ready")
        self.append()
        self.tick(None, delta=90_000, stop="before_publish", metadata=True)
        self.assertFalse(self.records())
        self.assertEqual(self.checkpoint()["cursor"], 2)
        self.append()
        self.tick(None, stop="after_publish", metadata=True)
        state = self.checkpoint()
        self.assertEqual((state["boundary"], state["cursor"], state["activation"]), (3, 3, self.now))
        self.append(date=apple(self.now))  # Late arrival from the gap.
        fresh = self.append()
        self.tick("lapsed")
        self.assertEqual(set(self.records()), {fresh})
        self.assertEqual(self.ledger("SELECT pending FROM events ORDER BY rowid"), [(0,), (1,)])

    def test_catch_up_respects_batch_size_and_arrival_order(self):
        self.activate()
        keys = [self.append(date=apple(self.now + i)) for i in range(1, 67)]
        self.tick("lapsed", delta=90_000)
        self.assertEqual(self.checkpoint()["cursor"], 64)
        self.assertEqual(set(self.records()), set(keys[:64]))
        first_batch = self.stamps()
        self.tick("ready")
        self.assertLessEqual(first_batch.items(), self.stamps().items())
        self.assertEqual(self.ledger("SELECT guid FROM events ORDER BY rowid"), [(k,) for k in keys])
        self.assertEqual(set(self.records()), set(keys))

    def test_lapse_keeps_early_retry(self):
        self.activate()
        key = self.append(date=apple(self.now + 90_001))
        self.tick("early", delta=90_000, metadata=True, recovered=True)
        self.assertFalse(self.records())
        self.tick("ready", delta=5_000)
        self.assertEqual(set(self.records()), {key})

    def test_lapse_keeps_expiry_report(self):
        self.activate()
        key = self.append()
        self.tick("ready")
        self.tick("expired", delta=DAY, recovered=True, expired=key)
        self.assertFalse(self.records())

    def test_recovery_health_survives_checkpoint_exit(self):
        self.configure(lapse="skip")
        self.activate()
        self.append()
        self.tick(None, delta=90_000, stop="after_checkpoint", metadata=True)
        self.assertNotIn("renewal", self.checkpoint())
        self.assertEqual(json.loads((self.private / "status.json").read_bytes()),
                         dict(code="lapsed", at_ms=self.now))
        fresh = self.append()
        self.tick("ready")
        self.assertEqual(set(self.records()), {fresh})

    def test_busy_reenrollment_preserves_first_fault(self):
        self.activate()
        self.configure(alias="changed")
        self.tick("changedIdentity", metadata=True, disabled=True)
        self.configure(generation=2)
        self.db.execute("BEGIN EXCLUSIVE")
        try:
            self.tick("busy", disabled=True)
        finally:
            self.db.rollback()
        self.activate()
        self.assertNotIn("first_fault", self.checkpoint())

    def test_service_retries_twice_while_source_locked(self):
        self.activate()
        key = self.append()
        original = self.grant()
        private = self.private / "status.json"
        self.db.execute("BEGIN EXCLUSIVE")
        started = time.monotonic()
        service = subprocess.Popen([OUT / "fixture", str(self.now + 60_000)], cwd=self.root,
                                   env=dict(os.environ, RETRY_SERVICE="1"),
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE)

        def wait_for(predicate, seconds):
            deadline = time.monotonic() + seconds
            while not predicate():
                self.assertIsNone(service.poll())
                self.assertLess(time.monotonic(), deadline, "missed scheduled retry")
                time.sleep(0.03)

        try:
            wait_for(lambda: json.loads(private.read_bytes())["code"] == "busy", 4)
            first = private.stat().st_ino
            wait_for(lambda: private.stat().st_ino != first, 9)
            self.assertGreaterEqual(time.monotonic() - started, 5)
            self.assertEqual(json.loads(private.read_bytes())["code"], "busy")
            self.assertEqual(self.grant(), original)
            self.db.rollback()
            wait_for(lambda: json.loads(private.read_bytes())["code"] == "ready", 9)
            self.assertGreaterEqual(time.monotonic() - started, 10)
            self.assertEqual(set(self.records()), {key})
        finally:
            self.db.rollback()
            if service.poll() is None:
                service.terminate()
            self.assertEqual(service.communicate(timeout=5), (b"", b""))

    def check_double_stop(self, mode, first, second):
        self.configure(lapse=mode)
        self.activate()
        # Interrupt catch-up itself. Skip has no event to interrupt on its
        # boundary pass, so interrupt the first eligible rows above that cut.
        if mode == "skip":
            self.append()
            self.tick("lapsed", delta=90_000, metadata=True)
            self.assertFalse(self.records())
        boundary = self.checkpoint()["boundary"]
        recovering = mode == "catch-up"
        keys = [self.append()]
        for index, point in enumerate((first, second)):
            keys.append(self.append())
            stamps = self.stamps()
            prior = self.grant()["expires_ms"]
            checked = self.checkpoint()["checked"]
            self.tick(None, stop=point, delta=90_000 if recovering and index == 0 else 100)
            state = self.checkpoint()
            self.assertEqual(state["boundary"], boundary)
            pending = self.now + 90_000
            visible = prior if point == "before_publish" else pending
            self.assertEqual(self.grant(), dict(enabled=True, generation=1, expires_ms=visible))
            if point == "after_checkpoint":
                self.assertNotIn("renewal", state)
                self.assertEqual((state["checked"], state["cursor"]), (self.now, boundary + len(keys)))
                recovering = False
            else:
                self.assertEqual(state["checked"], checked)
                self.assertEqual(state["renewal"], dict(observed=prior, pending=pending, lapsed=recovering))
            if point == "after_event":
                self.assertIn(keys[state["cursor"] - boundary], self.records())
            self.assertLessEqual(stamps.items(), self.stamps().items())
        stamps = self.stamps()
        self.tick("lapsed" if recovering else "ready")
        self.assertLessEqual(stamps.items(), self.stamps().items())
        self.assertEqual(self.ledger("SELECT guid FROM events ORDER BY rowid"), [(k,) for k in keys])
        self.assertEqual(set(self.records()), set(keys))
        self.assertEqual(self.checkpoint()["checked"], self.now)
        self.assertNotIn("renewal", self.checkpoint())
        stamps = self.stamps()
        self.tick("ready", metadata=True)
        self.assertEqual(self.stamps(), stamps)

    def check_rollback(self, mode):
        self.configure(lapse=mode)
        self.activate()
        original = self.grant()
        self.append()
        self.tick(None, stop="after_publish")
        self.tick(None, stop="before_publish")
        self.assertNotIn(original["expires_ms"], self.checkpoint()["renewal"].values())
        write(self.queue / "status.json", encoded(original))
        self.tick("staleConsent", metadata=True, disabled=True)
        self.assert_stopped("staleConsent")

    def check_bad_lease(self, mode, fault):
        self.configure(lapse=mode)
        self.activate()
        self.append()
        public = self.queue / "status.json"
        grant = self.grant()
        if fault == "missing":
            public.unlink()
        elif fault == "corrupt":
            write(public, b"{")
        else:
            grant.update({"disabled": dict(enabled=False), "generation": dict(generation=2),
                          "expiry": dict(expires_ms=grant["expires_ms"] - 1)}[fault])
            write(public, encoded(grant))
        self.tick("staleConsent", delta=90_000, metadata=True, disabled=True)
        self.assert_stopped("staleConsent")

    def check_lock_and_deadline(self, mode):
        self.configure(lapse=mode)
        self.activate()
        key = self.append()
        grant = self.grant()
        self.db.execute("BEGIN EXCLUSIVE")
        try:
            for delta in (60_000, 5_000):
                self.tick("busy", delta=delta)
                self.assertEqual(self.grant(), grant)
                self.assertNotIn("renewal", self.checkpoint())
        finally:
            self.db.rollback()
        self.tick("ready", delta=24_999, finish=2)
        self.assertEqual(set(self.records()), {key})
        self.assertEqual(self.grant()["expires_ms"], self.now + 90_000)
        self.assertNotIn("first_fault", self.checkpoint())


# Give each interruption pair its own synthetic home, database and test result.
STOPS = ("before_publish", "after_publish", "after_event", "after_checkpoint")
for mode in ("catch-up", "skip"):
    label = mode.replace("-", "_")
    for first in STOPS:
        for second in STOPS:
            setattr(Intake, f"test_{label}_{first}_then_{second}",
                    lambda self, m=mode, a=first, b=second: self.check_double_stop(m, a, b))
    for fault in ("missing", "corrupt", "disabled", "generation", "expiry"):
        setattr(Intake, f"test_{label}_bad_lease_{fault}",
                lambda self, m=mode, f=fault: self.check_bad_lease(m, f))
    setattr(Intake, f"test_{label}_rollback", lambda self, m=mode: self.check_rollback(m))
    setattr(Intake, f"test_{label}_lock_and_deadline", lambda self, m=mode: self.check_lock_and_deadline(m))


class Shipping(unittest.TestCase):
    def test_disabled_and_separate(self):
        job = plistlib.loads(Path("local.theseus.replies.plist").read_bytes())
        self.assertIs(job["Disabled"], True)
        self.assertEqual(job["Label"], "local.theseus.replies")
        self.assertEqual(job["ProgramArguments"],
                         ["/Applications/Theseus Replies.app/Contents/MacOS/TheseusReplies", "--serve"])
        app = OUT / "build" / "Theseus Replies.app" / "Contents"
        info = plistlib.loads((app / "Info.plist").read_bytes())
        self.assertEqual(info["CFBundleIdentifier"], job["Label"])
        self.assertNotIn("NSAppleEventsUsageDescription", info)
        self.assertFalse((app / "Resources").exists())
        fixture = app / "MacOS" / "TheseusReplies"
        self.assertEqual(subprocess.run([fixture, "--serve"], timeout=5).returncode, 64)
        swift = "\n".join(p.read_text() for p in Path(".").glob("*.swift"))
        for forbidden in ["NSUnarchiver", "NSKeyedUnarchiver", "NSAppleScript", "Process(", "URLSession", "osascript"]:
            self.assertNotIn(forbidden, swift)


if __name__ == "__main__":
    os.umask(0o077)
    unittest.main()
