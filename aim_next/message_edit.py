from __future__ import annotations

"""Editing a message (items 228, 452 and 614, docs/message-edit.md).

An edit by its author, a person or an agent, appends the message's next revision
to `message_revisions`; revision 1 is the row's own words. An edit may also
append verified images to the message's attachment list. Every read of a message's words, whole or as a preview or excerpt,
goes through the one words helper below (words, words_at, current_words), so
everything that shows a message shows its latest words, and
tests/test_message_words.py fails on any other read of messages.body.

The helper is also where an agent view marks the words it hands out: the
boundary (Store._hand_over) takes the marks out and records, per agent, the
highest revision of each message by someone else it was handed (message_exposures).
An edit sends a correction only to an agent reader that was handed the words
before (or any agent reader of a message sent before exposures were kept):
a delivery of the message at the new revision, in a delivery group of its own
kind ('correction'), so it is never unread, addressed, read through or
thumbed away. Only an ack of its own id, a newer correction of the same
message, or the agent losing the message settles it. People never get one.
Every reader, people and agents, gets an actor-scoped `edit` change keyed by
the message at its new revision.

An agent's edit (item 614) also keeps, for each person who had read the
message (their delivery of it settled), the revision they had read, in the
same table (message_exposures, a person's row), and makes the message unread
for them again where their delivery counts (not a message between others, nor
a subscription closed since). A view then gives that person, and nobody else, the words they
had read and no longer stand (`struck`), so their page shows them struck
through beside the new words. A person's edit does neither.

While its author has it open in Edit (its one edit session), a message is
held from agents: their views show it without its words, and their
unsettled deliveries of it wait in the state 'held' until the holder saves
or closes the edit, or the hold lapses.
"""

import contextvars
import json
import re
import uuid

from .contract import Refusal, _body, _identifier, _revision
from .operation_records import confirmation_notice, run_notice


# Version 40: each later revision of a message's words, and each delivery's
# revision, so one message can be delivered to one agent again at a later
# revision. Rows of message_revisions never change.
MESSAGE_REVISIONS_SCHEMA = [
    "CREATE TABLE message_revisions (message_id TEXT NOT NULL REFERENCES messages(id), revision INTEGER NOT NULL CHECK(revision>1), "
    "author_id TEXT NOT NULL REFERENCES actors(id), operation_id TEXT NOT NULL, body TEXT NOT NULL, edited_ms INTEGER NOT NULL, "
    "PRIMARY KEY(message_id,revision), UNIQUE(author_id,operation_id))",
    "CREATE TRIGGER immutable_message_revision_update BEFORE UPDATE ON message_revisions BEGIN SELECT RAISE(ABORT, 'immutable message revision'); END",
    "CREATE TRIGGER immutable_message_revision_delete BEFORE DELETE ON message_revisions BEGIN SELECT RAISE(ABORT, 'immutable message revision'); END",
]

DELIVERY_COLUMNS = "seq,id,message_id,recipient_id,group_id,state,topic_id"
# The deliveries table as version 39 keeps it (its topic column was added by version 18), and as version 40 builds it.
DELIVERIES_39 = ("CREATE TABLE deliveries (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, message_id TEXT NOT NULL REFERENCES messages(id), "
                 "recipient_id TEXT NOT NULL REFERENCES actors(id), group_id INTEGER NOT NULL REFERENCES delivery_groups(id), "
                 "state TEXT NOT NULL DEFAULT 'pending', topic_id TEXT, UNIQUE(message_id,recipient_id))")
DELIVERIES_40 = ("CREATE TABLE deliveries (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, message_id TEXT NOT NULL REFERENCES messages(id), "
                 "recipient_id TEXT NOT NULL REFERENCES actors(id), group_id INTEGER NOT NULL REFERENCES delivery_groups(id), "
                 "state TEXT NOT NULL DEFAULT 'pending', topic_id TEXT, revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0), "
                 "UNIQUE(message_id,recipient_id,revision))")
# What dropping the table drops with it, made again after its rows are back.
DELIVERY_INDEXES = [
    "CREATE INDEX recipient_deliveries ON deliveries(recipient_id,state,seq)",
    "CREATE INDEX pending_group_deliveries ON deliveries(group_id,seq) WHERE state='pending'",
    "CREATE INDEX pending_group_topic_deliveries ON deliveries(group_id,topic_id,seq) WHERE state='pending'",
    "CREATE TRIGGER delivery_topic_required BEFORE INSERT ON deliveries WHEN NEW.topic_id IS NULL "
    "BEGIN SELECT RAISE(ABORT, 'a delivery names its topic'); END",
]


def _rebuilt_deliveries(table, columns=DELIVERY_COLUMNS):
    """Build deliveries again as table, keeping every row, its id and seq, where the next seq goes on from
    (sqlite_sequence), its indexes and trigger. delivery_reasons refers to deliveries, so its rows are kept
    aside first and put back after."""
    return ["CREATE TABLE deliveries_kept AS SELECT %s FROM deliveries" % columns,
            "CREATE TABLE delivery_reasons_kept AS SELECT delivery_id,reason,topic_id,participant_epoch FROM delivery_reasons",
            "CREATE TABLE deliveries_sequence AS SELECT seq FROM sqlite_sequence WHERE name='deliveries'",
            "DELETE FROM delivery_reasons",
            "DROP TABLE deliveries", table,
            "INSERT INTO deliveries(%s) SELECT %s FROM deliveries_kept ORDER BY seq" % (columns, columns),
            "DELETE FROM sqlite_sequence WHERE name='deliveries'",
            "INSERT INTO sqlite_sequence(name,seq) SELECT 'deliveries',seq FROM deliveries_sequence",
            "INSERT INTO delivery_reasons(delivery_id,reason,topic_id,participant_epoch) SELECT delivery_id,reason,topic_id,participant_epoch "
            "FROM delivery_reasons_kept",
            "DROP TABLE deliveries_sequence", "DROP TABLE delivery_reasons_kept", "DROP TABLE deliveries_kept"] + DELIVERY_INDEXES


MESSAGE_EDIT_UP = MESSAGE_REVISIONS_SCHEMA + _rebuilt_deliveries(DELIVERIES_40)
MESSAGE_EDIT_DOWN = ["DROP TRIGGER immutable_message_revision_delete", "DROP TRIGGER immutable_message_revision_update",
                     "DROP TABLE message_revisions"] + _rebuilt_deliveries(DELIVERIES_39)
# Once any message is edited, version 39 would show its first words and lose the corrections' revisions.
MESSAGE_EDIT_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM message_revisions)"

# Version 72: an echo belongs to one immutable revision. Downgrading loses it.
EDIT_ECHO_UP = ["ALTER TABLE message_revisions ADD COLUMN edit_echo TEXT"]
EDIT_ECHO_DOWN = ["ALTER TABLE message_revisions DROP COLUMN edit_echo"]
EDIT_ECHO_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM message_revisions WHERE edit_echo IS NOT NULL)"
EDIT_ECHO_GROUP_MS = 120_000
EDIT_ECHO_LOOKBACK = 32
EDIT_ECHO_SNIPPET_CHARS = 100


# Version 41 (item 452, slice 2): each message's one edit session, which keeps the person's draft in Core and holds the
# message from agents while it is open; what each agent was handed of a person's message (its exposure); and the
# horizon, the last message sent before exposures were kept, so every message at or below it counts as handed at
# revision 1 to every agent reader. A held delivery is a delivery in the state 'held': deliveries.state has no CHECK,
# so that is a new value, not a new constraint, and every pending index leaves held rows out as it does acknowledged ones.
EDIT_SESSION_UP = [
    "CREATE TABLE message_edit_sessions (message_id TEXT PRIMARY KEY REFERENCES messages(id), actor_id TEXT NOT NULL REFERENCES actors(id), "
    "holder TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0), base_revision INTEGER NOT NULL CHECK(base_revision>0), draft TEXT NOT NULL, "
    "state TEXT NOT NULL CHECK(state IN ('open','saved','closed')), renewed_ms INTEGER NOT NULL, released_ms INTEGER)",
    "CREATE INDEX held_sessions ON message_edit_sessions(renewed_ms) WHERE state='open' AND released_ms IS NULL",
    "CREATE INDEX released_sessions ON message_edit_sessions(released_ms) WHERE released_ms IS NOT NULL",
    "CREATE TABLE message_exposures (actor_id TEXT NOT NULL REFERENCES actors(id), message_id TEXT NOT NULL REFERENCES messages(id), "
    "revision INTEGER NOT NULL CHECK(revision>0), PRIMARY KEY(actor_id,message_id))",
    "CREATE TRIGGER exposure_only_grows BEFORE UPDATE ON message_exposures WHEN NEW.revision<OLD.revision "
    "BEGIN SELECT RAISE(ABORT,'an exposure only grows'); END",
    "CREATE TRIGGER exposure_kept BEFORE DELETE ON message_exposures BEGIN SELECT RAISE(ABORT,'an exposure is kept'); END",
    "CREATE TABLE message_edit_horizon (seq INTEGER NOT NULL)",
    "INSERT INTO message_edit_horizon SELECT coalesce(max(seq),0) FROM messages",
]
EDIT_SESSION_DOWN = ["DROP TRIGGER exposure_kept", "DROP TRIGGER exposure_only_grows", "DROP INDEX released_sessions", "DROP INDEX held_sessions",
                     "DROP TABLE message_edit_horizon", "DROP TABLE message_exposures", "DROP TABLE message_edit_sessions"]
# An open session, held or lapsed, carries the person's Core draft; a held delivery has no meaning at version 40.
# Exposures are not counted: the next step up sets the horizon again, so every earlier message counts as handed.
EDIT_SESSION_OCCUPIED = ("SELECT EXISTS (SELECT 1 FROM message_edit_sessions WHERE state='open') "
                         "OR EXISTS (SELECT 1 FROM deliveries WHERE state='held')")


# What an agent view is reading (item 452). Store.view sets it around each run of a view handler (the boundary,
# Store._hand_over), so the words helper below knows whether it serves an agent, which messages are held now, and the
# run's random nonce; commands and open_media run with none. marks maps each token number this run handed out to the
# (message_id, revision) whose words follow it.
class Reading:
    __slots__ = ("agent", "started_ms", "held", "nonce", "marks", "marking", "clock_used", "opening_ids")

    def __init__(self, agent, now, held, nonce, marking=True):
        self.agent, self.started_ms, self.held = agent, now, held
        self.nonce, self.marks, self.marking = nonce, {}, marking
        self.clock_used = False
        self.opening_ids = None

    @property
    def now(self):
        # An answer based on time (e.g. a snooze) can change without a commit.
        self.clock_used = True
        return self.started_ms

    @property
    def held_after(self):
        # The exposure boundary rechecks edit holds separately.
        return self.started_ms - _hold_ms()


reading = contextvars.ContextVar("reading", default=None)
# Group 11's test mode: plain reads come back wrapped in U+E002, and mark takes the wrapper off, so a plain read that
# leaves a view without passing through mark shows.
PLAIN_PROBE = False
OPEN, CLOSE, PROBE = "\ue000", "\ue001", "\ue002"


def _hold_ms():
    from .contract import LIMITS
    return LIMITS["edit_hold_ms"]


# Item 614: agents edit their own words, so an agent's message handed to another agent is recorded too. The first post
# of a release that holds it says where that record begins (as stacks.record_wait_start does for item 475): an agent's
# message before it counts as handed at revision 1 to every agent reader, as a message at or below the horizon does.
AGENT_FROM_KEY = "agent_exposure_from_seq.614"


def record_agent_exposure_start(db, seq):
    """Called by every post (Conversation._publish) with its message's sequence: the first one says where agents'
    messages begin to be recorded as handed; every later one leaves it as it is."""
    db.execute("INSERT OR IGNORE INTO metadata(key,value) VALUES (?,?)", (AGENT_FROM_KEY, str(seq)))


def _counted_handed(kind, seq, horizon, agent_from):
    """Whether revision 1 of a message counts as handed to every agent reader with no record: a person's message at or
    below the horizon (version 41), or an agent's message from before AGENT_FROM_KEY (or with none yet)."""
    if kind == "human":
        return seq <= horizon
    return agent_from is None or seq < agent_from


def _agent_from(db):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (AGENT_FROM_KEY,)).fetchone()
    return int(row[0]) if row else None


def held_ids(db, now):
    """The ids of every message held now: its session is open and not released, and was renewed within edit_hold_ms."""
    return {row[0] for row in db.execute("SELECT message_id FROM message_edit_sessions INDEXED BY held_sessions "
                                         "WHERE state='open' AND released_ms IS NULL AND renewed_ms>?", (now - _hold_ms(),))}


def is_held(db, message_id, now):
    """Whether one message is held now (the clock rule), by its session's primary key."""
    return db.execute("SELECT 1 FROM message_edit_sessions WHERE message_id=? AND state='open' AND released_ms IS NULL AND renewed_ms>?",
                      (message_id, now - _hold_ms())).fetchone() is not None


def holding(db, message_id):
    """Whether one message is holding (the data rule): its session is open and not released, lapsed or not."""
    return db.execute("SELECT 1 FROM message_edit_sessions WHERE message_id=? AND state='open' AND released_ms IS NULL",
                      (message_id,)).fetchone() is not None


def held_refusal(message_id):
    """The refusal an agent's act on a held message meets: nothing done, nothing recorded."""
    return Refusal("MESSAGE_HELD", "%s is being edited by its author and is held until they save or leave the edit (at most %d minutes). "
                   "Nothing was done." % (message_id, _hold_ms() // 60000), recorded=False)


def withheld(message_id):
    """True only inside an agent view, for a message held when the view began."""
    current = reading.get()
    return current is not None and current.agent and message_id in current.held


def mark(message_id, revision, text, *, for_all_readers=False):
    """Mark agent words, or a snippet whose human exposure has no structural ID.

    The boundary only records markers in the final page, after clipping.
    """
    current = reading.get()
    if current is not None and PLAIN_PROBE and isinstance(text, str):
        text = text.replace(PROBE, "")
    if current is None or not current.marking or not text or not (current.agent or for_all_readers):
        return text
    number = len(current.marks)
    current.marks[number] = (message_id, revision)
    return OPEN + current.nonce + str(number) + CLOSE + text


def _plain_read(text):
    current = reading.get()
    if PLAIN_PROBE and current is not None and isinstance(text, str):
        return PROBE + text + PROBE
    return text


def marked_words(message_id, number, text, chars, plain):
    """The SQL function behind words(): a held message's words are "" in an agent view; otherwise the text, cut to chars
    characters (as substr(x,1,chars) keeps), plain for a read that measures or decides, marked for one handed out."""
    current = reading.get()
    if current is not None and current.agent and message_id in current.held:
        return ""
    if text is not None and chars is not None:
        text = text[:chars]
    if plain or current is None:
        return _plain_read(text)
    return mark(message_id, number, text)


def register(db):
    """Give one connection the words helper's SQL function. No schema object names it, so a connection without it
    (backup's, recovery's) still opens and reads the schema."""
    db.create_function("marked_words", 5, marked_words, deterministic=False)


def _marker():
    current = reading.get()
    return re.compile(re.escape(OPEN + current.nonce) + r"(\d+)" + re.escape(CLOSE)) if current is not None else None


def plain(value):
    """value with this view's complete markers taken out of every string, keys included: what a size bound measures."""
    current = reading.get()
    if current is None or not current.marks:
        return value
    pattern = _marker()

    def walk(item):
        if isinstance(item, str):
            return pattern.sub(lambda found: "" if int(found.group(1)) in current.marks else found.group(0), item) if OPEN in item else item
        if isinstance(item, dict):
            return {walk(key): walk(entry) for key, entry in item.items()}
        if isinstance(item, (list, tuple)):
            return [walk(entry) for entry in item]
        return item
    return walk(value)


def _collapsed(text):
    return " ".join(text.split())


def _head(excerpt):
    """A stored quote's head: its first non-empty line, whitespace collapsed, cut to 40 characters."""
    for line in excerpt.splitlines():
        if line.strip():
            return _collapsed(line)[:40]
    return ""


def handed(db, current, answer):
    """The boundary's walk of one run's answer: (the answer with exactly this run's complete markers taken out of every
    string, dict keys included, depth first; the (message_id, revision) pairs it handed).

    Each complete marker of this run's nonce with a token number this run handed out gives its pair, and the text from
    it to the next such marker or the string's end is its fragment. A message's own stored quotes whose head that
    fragment holds give their source too (one level), at the revision the quote names, or 1. Anything else that
    begins with U+E000 and this run's nonce is a cut or rewritten marker, which no view may return: StoreError."""
    from .contract import StoreError
    pattern = re.compile(re.escape(OPEN + current.nonce) + r"(\d+)" + re.escape(CLOSE))
    leftover = OPEN + current.nonce
    found = []

    def walk(item):
        if isinstance(item, str):
            if OPEN not in item:
                return item
            spots = [spot for spot in pattern.finditer(item) if int(spot.group(1)) in current.marks]
            for number, spot in enumerate(spots):
                end = spots[number + 1].start() if number + 1 < len(spots) else len(item)
                found.append(current.marks[int(spot.group(1))] + (item[spot.end():end],))
            kept, start = [], 0
            for spot in spots:
                kept.append(item[start:spot.start()])
                start = spot.end()
            kept.append(item[start:])
            stripped = "".join(kept)
            if leftover in stripped:
                raise StoreError("A view's answer kept a cut or rewritten words marker; nothing was returned")
            return stripped
        if isinstance(item, dict):
            return {walk(key): walk(value) for key, value in item.items()}
        if isinstance(item, list):
            return [walk(value) for value in item]
        if isinstance(item, tuple):
            return tuple(walk(value) for value in item)
        return item
    answer = walk(answer)
    pairs = [(message_id, number) for message_id, number, _ in found]
    if found:
        ids = sorted({message_id for message_id, _, _ in found})
        stored = dict(db.execute("SELECT m.id,m.quotes FROM messages m WHERE m.id IN (SELECT value FROM json_each(?))", (json.dumps(ids),)).fetchall())
        for message_id, _, fragment in found:
            text = _collapsed(fragment)
            for quote in json.loads(stored.get(message_id) or "[]"):
                source = quote.get("source") if isinstance(quote, dict) else None
                if not isinstance(source, dict) or source.get("kind") != "message" or not isinstance(quote.get("excerpt"), str):
                    continue
                head = _head(quote["excerpt"])
                if head and head in text:
                    number = source.get("revision")
                    pairs.append((source.get("id"), number if isinstance(number, int) and not isinstance(number, bool) and number > 0 else 1))
    return answer, pairs


def growing(db, actor, pairs):
    """The pairs that grow what the actor is known to have been handed, one per message at its highest revision: the
    message is someone else's, the revision is above the one recorded (0 when none), and it is not revision 1 of a
    message that counts as handed already (_counted_handed: a person's at or below the horizon, an agent's from before
    agents' messages were recorded)."""
    if not pairs:
        return []
    highest = {}
    for message_id, number in pairs:
        if isinstance(message_id, str):
            highest[message_id] = max(number, highest.get(message_id, 0))
    horizon = db.execute("SELECT coalesce(max(seq),0) FROM message_edit_horizon").fetchone()[0]
    agent_from = _agent_from(db)
    rows = db.execute("SELECT m.id,m.seq,m.author_id,a.kind,coalesce(e.revision,0) AS known FROM messages m JOIN actors a ON a.id=m.author_id "
                      "LEFT JOIN message_exposures e ON e.actor_id=? AND e.message_id=m.id WHERE m.id IN (SELECT value FROM json_each(?))",
                      (actor, json.dumps(sorted(highest)))).fetchall()
    return [(row["id"], highest[row["id"]]) for row in rows
            if row["author_id"] != actor and highest[row["id"]] > row["known"]
            and not (highest[row["id"]] == 1 and _counted_handed(row["kind"], row["seq"], horizon, agent_from))]


# The words helper. Each is SQL for the messages row named alias: its current words, their revision (1 when never
# edited) and when they were written by an edit (NULL when never edited). words() reads through marked_words, so an
# agent view gets a held message's words as "" and every other message's words marked with their revision; chars
# cuts them before they are marked, and plain reads them unmarked to measure or decide.
def words(alias="m", chars=None, plain=False):
    return ("marked_words(%s.id,%s,coalesce((SELECT r.body FROM message_revisions r WHERE r.message_id=%s.id ORDER BY r.revision DESC LIMIT 1),%s.body),%s,%d)"
            % (alias, revision(alias), alias, alias, "NULL" if chars is None else int(chars), 1 if plain else 0))


def revision(alias="m"):
    return "coalesce((SELECT max(r.revision) FROM message_revisions r WHERE r.message_id=%s.id),1)" % alias


def edited(alias="m"):
    return "(SELECT r.edited_ms FROM message_revisions r WHERE r.message_id=%s.id ORDER BY r.revision DESC LIMIT 1)" % alias


def current_words(db, message_id, shape=None, plain=False):
    """(words, revision, edited_ms) of one message as it reads now: shaped (shape applied to the plain words), and
    marked in an agent view unless plain. A held message's words are "" in an agent view."""
    row = db.execute("SELECT " + words(plain=True) + "," + revision() + "," + edited() + " FROM messages m WHERE m.id=?", (message_id,)).fetchone()
    if row is None:
        return (None, None, None)
    text = row[0] if shape is None else shape(row[0])
    return (text if plain else mark(message_id, row[1], text), row[1], row[2])


def edit_ask_rows(db, message_ids):
    """Read Asks added by edits to the supplied public messages."""
    return db.execute(
        "SELECT d.message_id,d.recipient_id,h.closed FROM json_each(?) wanted "
        "CROSS JOIN deliveries d INDEXED BY ordinary_message_delivery "
        "ON d.message_id=wanted.value AND d.revision=1 AND d.answer_id IS NULL "
        "CROSS JOIN delivery_reasons r ON r.delivery_id=d.id AND r.reason='addressed' "
        "JOIN messages m ON m.id=d.message_id "
        "JOIN message_addressees a ON a.topic_id=m.topic_id AND a.actor_id=d.recipient_id AND a.seq=m.seq "
        "LEFT JOIN health_watches h ON h.source_id=d.message_id AND h.agent_id=d.recipient_id "
        "WHERE NOT EXISTS (SELECT 1 FROM json_each(m.addressees) original WHERE original.value=d.recipient_id) "
        "ORDER BY d.recipient_id", (json.dumps(list(message_ids)),),
    )


def edit_ask_fields(db, items, actor):
    """Project the addressed agents added by edits, using the ordinary delivery index."""
    edited_items = {
        item["id"] if "id" in item else item["source_ref"]["id"]: item for item in items
        if item["revision"] > 1 and item["author_kind"] == "human"
        and not (item.get("withheld") or item.get("whisper") or item.get("removal"))
    }
    if not edited_items:
        return
    for row in edit_ask_rows(db, edited_items):
        item = edited_items[row["message_id"]]
        item.setdefault("added_edit_asks", []).append(row["recipient_id"])
        if item.get("author_id") == actor and row["closed"] == 0:
            item["awaiting_edit_ask"] = True


def asked_in_edit(db, message_id, agent):
    """Whether this agent was added to the message's original addressees."""
    return db.execute(
        "SELECT 1 FROM messages m JOIN message_addressees added "
        "ON added.topic_id=m.topic_id AND added.actor_id=?1 AND added.seq=m.seq "
        "WHERE m.id=?2 AND NOT EXISTS (SELECT 1 FROM json_each(m.addressees) original WHERE original.value=?1)",
        (agent, message_id),
    ).fetchone() is not None


def words_at(db, message_id, number, shape=None, plain=False):
    """(words, edited_ms) of one revision of one message, or None when it has no such revision; shaped, held and
    marked with that revision as current_words does."""
    if number == 1:
        row = db.execute("SELECT marked_words(m.id,1,m.body,NULL,1),NULL FROM messages m WHERE m.id=?", (message_id,)).fetchone()
    else:
        row = db.execute("SELECT marked_words(r.message_id,r.revision,r.body,NULL,1),r.edited_ms FROM message_revisions r WHERE r.message_id=? AND r.revision=?",
                         (message_id, number)).fetchone()
    if row is None:
        return None
    text = row[0] if shape is None else shape(row[0])
    return (text if plain else mark(message_id, number, text), row[1])


def every_revision(db, message_id):
    """{revision: words} of one message, every revision it has had, read plain (a command's decision)."""
    found = {1: db.execute("SELECT marked_words(m.id,1,m.body,NULL,1) FROM messages m WHERE m.id=?", (message_id,)).fetchone()[0]}
    found.update(db.execute("SELECT r.revision,marked_words(r.message_id,r.revision,r.body,NULL,1) FROM message_revisions r WHERE r.message_id=?",
                            (message_id,)).fetchall())
    return found


def quoted_revision(db, message_id, quote_source, excerpt):
    """Check a quote's excerpt against the message it quotes. The source names the revision it quoted when the
    writer's page knew it: the excerpt must be in that revision. A quote naming none (written before edits
    existed) may quote any revision, and records none. Refuses INVALID_QUOTE."""
    texts = every_revision(db, message_id)
    if "revision" in quote_source:
        number = quote_source["revision"]
        if isinstance(number, bool) or not isinstance(number, int) or number not in texts or excerpt not in texts[number]:
            raise Refusal("INVALID_QUOTE", "The excerpt must preserve the words of the revision it quotes")
        return
    if not any(excerpt in text for text in texts.values()):
        raise Refusal("INVALID_QUOTE", "The excerpt must preserve the referenced source's words")


# What a person who had read a message sees once its agent author edits it (item 614): the words they had read that the
# latest words no longer hold, each placed where it stood. Words are runs of letters and digits, and each other mark
# stands alone, so "85," becoming "86," strikes "85" and keeps the comma; a change of spacing alone shows nothing. The
# words compared are what lies between the two texts' common start and end, by the shortest edit (Myers), which costs
# little for a correction of a few words. Bounded, since a message's words reach a megabyte: a middle part of more than
# STRUCK_TOKENS words, or one that needs more than STRUCK_EDITS words changed, is one change; at most STRUCK_CUTS places
# are given, and each place's words are cut to STRUCK_CHARS characters.
TOKENS = re.compile(r"\s+|\d+(?:[.,:]\d+)*%?|\w+|[^\w\s]")
STRUCK_TOKENS = 20000
STRUCK_EDITS = 400
STRUCK_CUTS = 50
STRUCK_CHARS = 1000


def _units(text):
    """text's length as a page counts it, in UTF-16 code units."""
    return len(text.encode("utf-16-le")) // 2


def _runs(a, b):
    """Changed token ranges [(i1, i2, j1, j2)]; None above STRUCK_EDITS."""
    n, m = len(a), len(b)
    frontier, trace = {1: 0}, []
    for d in range(min(n + m, STRUCK_EDITS) + 1):
        trace.append(dict(frontier))
        for k in range(-d, d + 1, 2):
            x = frontier[k + 1] if k == -d or (k != d and frontier[k - 1] < frontier[k + 1]) else frontier[k - 1] + 1
            y = x - k
            while x < n and y < m and a[x] == b[y]:
                x, y = x + 1, y + 1
            frontier[k] = x
            if x >= n and y >= m:
                return _walk_back(trace, n, m)
    return None


def _walk_back(trace, x, y):
    """Keep both deletions and insertions from the shortest edit's trace."""
    changes = []
    for d in range(len(trace) - 1, -1, -1):
        frontier, k = trace[d], x - y
        before = k + 1 if k == -d or (k != d and frontier[k - 1] < frontier[k + 1]) else k - 1
        px = frontier[before]
        py = px - before
        while x > px and y > py:
            x, y = x - 1, y - 1
        if d > 0:
            changes.append((px, x, py, y))
        x, y = px, py
    runs = []
    for i1, i2, j1, j2 in reversed(changes):
        if runs and runs[-1][1] == i1 and runs[-1][3] == j1:
            runs[-1] = (runs[-1][0], i2, runs[-1][2], j2)
        else:
            runs.append((i1, i2, j1, j2))
    return runs


def struck_words(old, new):
    """Bounded {cuts, added}, positioned in new's UTF-16 units (item 1169)."""
    a, b = TOKENS.findall(old), TOKENS.findall(new)
    start = 0
    while start < len(a) and start < len(b) and a[start] == b[start]:
        start += 1
    end = 0
    while end < len(a) - start and end < len(b) - start and a[len(a) - 1 - end] == b[len(b) - 1 - end]:
        end += 1
    middle_a, middle_b = a[start:len(a) - end], b[start:len(b) - end]
    runs = None if len(middle_a) + len(middle_b) > STRUCK_TOKENS else _runs(middle_a, middle_b)
    if runs is None:
        runs = [(0, len(middle_a), 0, len(middle_b))]
    # A shared word (including a whole number), with spaces/punctuation, joins
    # nearby changes into one readable phrase. Never merge across two words.
    merged = []
    for i1, i2, j1, j2 in runs:
        if merged:
            previous = merged[-1]
            gap_a, gap_b = middle_a[previous[1]:i1], middle_b[previous[3]:j1]
            if gap_a == gap_b and sum(bool(re.search(r"\w", token)) for token in gap_b) <= 1:
                merged[-1] = (previous[0], i2, previous[2], j2)
                continue
        merged.append((i1, i2, j1, j2))
    places = [_units("".join(b[:start]))]
    for token in middle_b:
        places.append(places[-1] + _units(token))
    cuts, added = [], []
    for i1, i2, j1, j2 in merged:
        old_words = "".join(middle_a[i1:i2]).strip()
        replacement = "".join(middle_b[j1:j2])
        new_words = replacement.strip()
        at = places[j1] + _units(replacement[:len(replacement) - len(replacement.lstrip())])
        if old_words and len(cuts) < STRUCK_CUTS:
            cuts.append({"at": at, "words": old_words[:STRUCK_CHARS] + ("\u2026" if len(old_words) > STRUCK_CHARS else "")})
        if new_words and len(added) < STRUCK_CUTS:
            added.append({"start": at, "end": at + _units(new_words)})
    return {"cuts": cuts, "added": added}


# These frequent transpositions are unambiguous in plain English prose.
# General edit distance would misclassify real changes such as trial → trail.
PROSE_TYPOS = {
    "adn": "and", "ahve": "have", "becuase": "because", "freind": "friend",
    "htis": "this", "jsut": "just", "recieve": "receive", "taht": "that",
    "teh": "the", "thier": "their", "tihs": "this", "waht": "what",
    "whcih": "which", "wiht": "with", "woudl": "would", "wuold": "would",
}


def _mechanical_edit(before, after):
    old_lines, new_lines = before.splitlines(keepends=True), after.splitlines(keepends=True)
    if len(old_lines) != len(new_lines):
        return False
    fence = None
    for prior, new in zip(old_lines, new_lines):
        delimiter = re.match(r" *(`{3,}|~{3,})", prior)
        if delimiter:
            if prior != new:
                return False
            if fence is None:
                fence = delimiter[1]
            elif prior.lstrip().startswith(fence) and not prior.lstrip()[len(delimiter[1]):].strip():
                fence = None
        if prior == new:
            continue
        if fence or re.search(r"[`/\\\t]", prior + new):
            return False
        left, right = prior.rstrip(" \r\n"), new.rstrip(" \r\n")
        a, b = left.lstrip(" "), right.lstrip(" ")
        indent = len(left) - len(a)
        if indent >= 4 or indent != len(right) - len(b) or prior[len(left):] != new[len(right):]:
            return False
        if (" " in a and " " in b and a[-1] in ".?!" and b[-1] in ".?!"
                and re.match(r"[A-Za-z][a-z]", a) and re.match(r"[A-Za-z][a-z]", b)):
            a, b = a[0].lower() + a[1:], b[0].lower() + b[1:]
        words = r"\w+|[^\w\s]"
        old, current = re.findall(words, a), re.findall(words, b)
        if len(old) != len(current) or any(x != y and PROSE_TYPOS.get(x.lower()) != y.lower()
                                           for x, y in zip(old, current)):
            return False
    return True


def _latest_edit_echo(db, message_id, revision):
    return db.execute("SELECT revision,edited_ms,edit_echo FROM message_revisions WHERE message_id=? "
                      "AND revision BETWEEN ? AND ? AND edit_echo IS NOT NULL ORDER BY revision DESC LIMIT 1",
                      (message_id, max(2, revision - EDIT_ECHO_LOOKBACK + 1), revision)).fetchone()


def _added_words(utf16, change, limit):
    start = change["start"] * 2
    end = min(change["end"] * 2, start + limit * 4)
    text = utf16[start:end].decode("utf-16-le", errors="ignore")
    return text if len(text) <= limit and end == change["end"] * 2 else text[:limit].rstrip() + "…"


def _echo_summary(changes, after):
    if not changes["added"]:
        return "Removed wording" if changes["cuts"] else "Revised wording"
    utf16 = after.encode("utf-16-le")
    snippets = []
    for change in changes["added"][:3]:
        snippets.append(" ".join(_added_words(utf16, change, EDIT_ECHO_SNIPPET_CHARS).split()))
    snippet = " … ".join(snippets)
    if len(snippet) > EDIT_ECHO_SNIPPET_CHARS:
        snippet = snippet[:EDIT_ECHO_SNIPPET_CHARS].rstrip() + "…"
    return ("Revised wording to “%s”" if changes["cuts"] else "Added “%s”") % snippet


def write_edit_echo(db, message_id, number, edited_ms, before, after):
    if _mechanical_edit(before, after):
        return None
    group, baseline = number, before
    previous = _latest_edit_echo(db, message_id, number - 1)
    if previous is not None and 0 <= edited_ms - previous["edited_ms"] <= EDIT_ECHO_GROUP_MS:
        anchor = json.loads(previous["edit_echo"])["group_revision"]
        first_words = words_at(db, message_id, anchor - 1, plain=True)[0]
        if first_words != after:
            group, baseline = anchor, first_words
    return json.dumps({"group_revision": group, "summary": _echo_summary(struck_words(baseline, after), after)}, ensure_ascii=False)


def edit_echo_metadata(db, message_id, current, number=None):
    if current <= 1:
        return None
    if number is None:
        row = _latest_edit_echo(db, message_id, current)
    else:
        row = db.execute("SELECT revision,edited_ms,edit_echo FROM message_revisions WHERE message_id=? "
                         "AND revision=? AND edit_echo IS NOT NULL", (message_id, number)).fetchone()
    return dict(json.loads(row["edit_echo"]), revision=row["revision"], edited_ms=row["edited_ms"]) if row else None


def edit_echo_summaries(db, message_id, current):
    """Return the grouped summaries in the feed's edit window."""
    groups = {}
    for row in db.execute("SELECT revision,edited_ms,edit_echo FROM message_revisions WHERE message_id=? "
                          "AND revision BETWEEN ? AND ? AND edit_echo IS NOT NULL ORDER BY revision DESC",
                          (message_id, max(2, current - EDIT_ECHO_LOOKBACK + 1), current)):
        metadata = json.loads(row["edit_echo"])
        group = metadata["group_revision"]
        if group in groups:
            continue
        # A topic page may show current words. An exact source read owns the
        # permission check for words that have since been replaced.
        groups[group] = dict(metadata, revision=row["revision"], edited_ms=row["edited_ms"],
                             summary=metadata["summary"] if row["revision"] == current else "Revised wording")
    if not groups and current > EDIT_ECHO_LOOKBACK + 1:
        older = db.execute("SELECT revision,edited_ms,edit_echo FROM message_revisions WHERE message_id=? "
                           "AND revision<? AND edit_echo IS NOT NULL ORDER BY revision DESC LIMIT 1",
                           (message_id, current - EDIT_ECHO_LOOKBACK + 1)).fetchone()
        if older:
            return [dict(json.loads(older["edit_echo"]), revision=older["revision"],
                         edited_ms=older["edited_ms"], summary="Revised wording")]
    return list(groups.values())


def edit_history_page(db, message_id, before):
    """Saved revision identities. The exact source read decides which words a reader can see."""
    rows = db.execute("SELECT revision,edited_ms FROM message_revisions WHERE message_id=? "
                      "AND revision<? ORDER BY revision DESC LIMIT ?",
                      (message_id, before, EDIT_ECHO_LOOKBACK + 1)).fetchall()
    items = [[row["revision"], row["edited_ms"]] for row in rows[:EDIT_ECHO_LOOKBACK]]
    return {"items": items, "before": items[-1][0] if len(rows) > EDIT_ECHO_LOOKBACK else None}


def _person_exposed_revision(db, actor, message_id):
    row = db.execute("SELECT e.revision FROM message_exposures e JOIN actors a ON a.id=e.actor_id AND a.kind='human' "
                     "WHERE e.actor_id=? AND e.message_id=?", (actor, message_id)).fetchone()
    return row[0] if row else None


def _source_diff(db, message_id, current, before_revision, after_revision, author, exposed, *, summarize=False):
    before = words_at(db, message_id, before_revision, plain=True)[0]
    after = words_at(db, message_id, after_revision, plain=True)[0]
    changes = struck_words(before, after)
    summary = _echo_summary(changes, after) if summarize else None
    if not author and exposed != before_revision:
        changes["cuts"] = []
    if after_revision != current:
        utf16 = after.encode("utf-16-le")
        changes["added"] = [dict(change, words=_added_words(utf16, change, STRUCK_CHARS)) for change in changes["added"]]
    return dict(changes, from_revision=before_revision, to_revision=after_revision), summary


def edit_history_diff(db, actor, message_id, author_id, current, number):
    author = actor == author_id
    exposed = None if author else _person_exposed_revision(db, actor, message_id)
    if number < current and not (author or exposed == number):
        return None
    diff, _ = _source_diff(db, message_id, current, number - 1, number, author, exposed)
    return diff


def edit_echo_for_source(db, actor, message, current, number=None):
    echo = edit_echo_metadata(db, message["id"], current, number)
    if echo is None:
        return None
    author = message["author_id"] == actor
    exposed = None if author else _person_exposed_revision(db, actor, message["id"])
    if number is not None and number < current and not (author or exposed == number):
        return None
    to_revision = current if number is None else number
    from_revision = echo["group_revision"] - 1
    diff, summary = _source_diff(db, message["id"], current, from_revision, to_revision, author, exposed,
                                 summarize=echo["revision"] != to_revision)
    if summary is not None:
        echo["summary"] = summary
    return dict(echo, diff=diff)


def struck(db, actor, message_id, revision_now, words_now, shown=None):
    """What one reader sees struck through on one message, or None: for a person whose row of message_exposures (written
    by the message's agent author's edit, item 614) names a revision they had read below the latest, {revision, cuts, added}
    from struck_words; shown clips these ranges to a card's excerpt. None for an agent, a message never edited, or a person with no such row."""
    if revision_now <= 1:
        return None
    exposed = _person_exposed_revision(db, actor, message_id)
    if exposed is None or exposed >= revision_now:
        return None
    before = words_at(db, message_id, exposed, plain=True)
    if before is None:
        return None
    changes = struck_words(before[0], words_now)
    if shown is not None:
        limit = _units(shown)
        changes["cuts"] = [cut for cut in changes["cuts"] if cut["at"] < limit]
        changes["added"] = [{"start": run["start"], "end": min(run["end"], limit)}
                            for run in changes["added"] if run["start"] < limit]
    return dict(changes, revision=exposed) if changes["cuts"] or changes["added"] else None


EDIT_ARGUMENTS = "Name one message and its new words"
SESSION_ARGUMENTS = "Name one message and this edit's holder"
DRAFT_ARGUMENTS = "Name one message, this edit's holder, its words and the revision they start from"
# Only a person opens a message in Edit, which holds it from agents while they write; an agent saves its new words
# at once (message.edit), and so opens no session (item 614).
ONLY_PEOPLE = "Only people open a message in Edit; an agent saves its new words with message.edit"
ONLY_AUTHOR = "Only whoever wrote a message edits it"
UNCHANGED = "These are the message's words already; nothing was edited"
EMPTY = "A message needs writing or an attachment"
TAKEN = "This edit is open on another device"
CLOSED = "This edit is no longer open; its words are kept on this device"
BASE = "base_revision is one of the message's revisions"
EDIT_NUDGE_MS = 120_000
EDIT_NUDGE_POSTS = 64


class MessageEdit:
    def _view_post_edit_hint(self, db, actor, args):
        """Give the agent an edit fence using only message metadata."""
        check_ask = set(args) == {"message_id", "include_open_ask"} and args["include_open_ask"] is True
        if not check_ask and set(args) not in ({"message_id"}, {"topic_id", "reply_to"}):
            raise Refusal("INVALID_ARGUMENT", "Name the posted message or the topic and public message you are replying to")
        result = {"instance_id": self.instance_id, "edit": None}
        if self._actor(db, actor)["kind"] != "agent":
            return result

        def editable(message_id):
            try:
                self._editable(db, actor, message_id, people=False)
            except Refusal:
                return None
            number = db.execute("SELECT " + revision() + " FROM messages m WHERE m.id=?", (message_id,)).fetchone()[0]
            return {"message_id": message_id, "revision": number}

        if "message_id" in args:
            result["edit"] = editable(_identifier(args["message_id"], "message_id"))
            if check_ask and result["edit"]:
                question = self._question_value(db, actor, args["message_id"])
                result["open_ask"] = bool(question and question["state"] == "waiting")
            return result

        from .delivery import _now_ms
        from .stacks import StackRoots
        target, topic = self._acted_message(db, actor, {"message_id": args["reply_to"]})
        if target["private_to"] is not None or topic["id"] != _identifier(args["topic_id"], "topic_id"):
            return result
        roots = StackRoots(db, actor)
        root = roots.root(target["id"])
        now = _now_ms()
        # The existing public-writing index can seek to the newest own post
        # directly. Bound the window before checking ancestry or timestamps.
        recent = db.execute(
            "SELECT id,sent_ms FROM messages INDEXED BY public_actor_writing "
            "WHERE topic_id=? AND author_id=? AND private_to IS NULL ORDER BY seq DESC LIMIT ?",
            (topic["id"], actor, EDIT_NUDGE_POSTS))
        for row in recent:
            if 0 <= now - row["sent_ms"] <= EDIT_NUDGE_MS and roots.root(row["id"]) == root:
                hint = editable(row["id"])
                if hint:
                    result["edit"] = hint
                    break
        return result

    def _editable(self, db, actor, message_id, reached=True, people=True, removed=False):
        """The checks after the words' size, in order: the actor reaches the message (a whisper outside them, or a
        message they cannot read, is refused as an unknown id), is a person when people is true (an edit session's
        commands; message.edit passes False, item 614), wrote it, and its outcome is not kept to read (skipped by
        message.edit_close, so a hold can always be ended)."""
        message = self._message_access(db, actor, _identifier(message_id, "message_id"), removal=removed)
        if people and self._actor(db, actor)["kind"] != "human":
            raise Refusal("FORBIDDEN", ONLY_PEOPLE)
        if message["author_id"] != actor:
            raise Refusal("FORBIDDEN", ONLY_AUTHOR)
        if not removed and db.execute('SELECT 1 FROM message_removals WHERE message_id=?', (message_id,)).fetchone():
            raise Refusal('MESSAGE_REMOVED', 'This message was removed; its original words are kept.', recorded=False)
        if reached:
            # An edit writes only actor-scoped changes, which the guard passes: refused here in an outcome kept to
            # read, reached, archived or completed (item 404).
            self._refuse_if_closed(db, actor, db.execute("SELECT workspace_id FROM topics WHERE id=?", (message["topic_id"],)).fetchone()[0])
        if run_notice(db, message_id):
            raise Refusal("FORBIDDEN", "A cover Run notice cannot be edited or removed")
        from .release_cards import editing, message_key
        if not editing.get() and db.execute("SELECT 1 FROM metadata WHERE key=?", (message_key(message["id"]),)).fetchone():
            raise Refusal("TYPED_CARD_UPDATE_REQUIRED", "Update this release through its typed release-card writer")
        return message

    def _command_message_edit(self, db, actor, envelope, *, completion_question=None):
        from . import agent_prose, ask_guidance
        from .health import HEALTH_ACTOR
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"message_id"} or "body" not in args or set(args) - {"body", "holder", "attachments", "asks", "long_reason"}:
            raise Refusal("INVALID_ARGUMENT", EDIT_ARGUMENTS)
        body = _body(args["body"])
        holder = _identifier(args["holder"], "holder") if "holder" in args else None
        override = agent_prose.reason(args["long_reason"]) if "long_reason" in args else None
        # 2-4. Reach, the author (a person or an agent, item 614), an outcome not reached.
        message = self._editable(db, actor, target["message_id"], people=False)
        if confirmation_notice(db, message["id"]):
            raise Refusal("FORBIDDEN", "A scheduled confirmation cannot be edited")
        # 5. Fenced on the revision the editor started from.
        now_words, current, _ = current_words(db, message["id"], plain=True)
        _revision(envelope["expected"], "message_revision", current)
        from .reply_passages import keep_on_edit
        protected = keep_on_edit(db, message["id"], body)
        authored = body[protected:]
        if body != now_words:
            body = self._checked_edited_links(db, actor, message, body, protected)
        # 6-7. Words or an attachment, and words that differ.
        stored, workspace_id, addressed, intent = db.execute(
            "SELECT m.attachments,t.workspace_id,m.addressees,m.intent FROM messages m JOIN topics t ON t.id=m.topic_id WHERE m.id=?",
            (message["id"],)).fetchone()
        attachments = json.loads(stored)
        added_images = (self._edit_images(db, actor, args["attachments"], attachments, workspace_id)
                        if "attachments" in args else [])
        if not body.strip() and not (attachments or added_images):
            raise Refusal("EMPTY_MESSAGE", EMPTY)
        # Two scheduled runs can have identical wall times. The new counted
        # receipt and its choices still need their own revision fence.
        if body == now_words:
            if not added_images and completion_question is None:
                raise Refusal("INVALID_ARGUMENT", UNCHANGED)
        asked = self._asked_by_edit(db, actor, message, now_words, body, args["asks"]) if "asks" in args else []
        if added_images:
            self._append_message_images(db, message, attachments, added_images)
        from . import delivery
        number, edited_ms = current + 1, delivery._now_ms()
        # Only the author can edit. A person editing a previous delegated send
        # writes as themselves, independently of the original agent writer.
        if actor != HEALTH_ACTOR and self._actor_kind(db, actor) == "agent":
            private = message["private_to"]
            recipients = [private] if private else json.loads(addressed)
            if private is None and intent == "tell" and authored != now_words[protected:]:
                ask_guidance.check_tell_question(self, db, actor, recipients, authored)
            agent_prose.enforce(db, recipients, authored, override, edited_ms)
        echo = write_edit_echo(db, message["id"], number, edited_ms, now_words, body)
        db.execute("INSERT INTO message_revisions(message_id,revision,author_id,operation_id,body,edited_ms,edit_echo) VALUES (?,?,?,?,?,?,?)",
                   (message["id"], number, actor, envelope["operation_id"], body, edited_ms, echo))
        from .message_links import write_message_links
        links_changed = write_message_links(db, message["id"], body, replace=True)
        if len(body) <= 8000 and "archive" in body.lower() and self._actor_kind(db, actor) == "human":
            from .stacks import record_archive_request_edit
            record_archive_request_edit(db, message["id"], number, body)
        linked_cover = self._revise_linked_ask(db, actor, message["id"], number, completion_question)
        # The holder's Save ends the edit session and releases the hold before any correction is queued, so released
        # deliveries are pending again when the corrections run. Any other Save leaves the session as it is.
        session = db.execute("SELECT * FROM message_edit_sessions WHERE message_id=?", (message["id"],)).fetchone()
        closed = holder is not None and session is not None and session["state"] == "open" and session["holder"] == holder
        result = {"message_id": message["id"], "revision": number, "edited_ms": edited_ms, "session_closed": closed}
        if added_images:
            result["added_images"] = [image["name"] for image in added_images]
        if closed:
            result["session_revision"] = self._end_session(db, message, session, "saved")
            self._release(db, message["id"], edited_ms)
        elif added_images:
            self._refresh_file_tags(db, [image["id"] for image in added_images], topics=[message["topic_id"]])
            self._announce_message_files(db, [message["id"]])
        readers = self._message_readers(db, message, actor)
        reader_agents = [reader for reader in readers if reader != actor and self._actor_kind(db, reader) == "agent"
                         and not self._retired_agent(db, reader)]
        # Only an agent that was handed the old words is corrected: one with an exposure of the message, or any reader
        # of a message that counts as handed with no record (a person's at or below the horizon, before exposures were
        # kept; an agent's from before agents' messages were recorded, item 614).
        sent = db.execute("SELECT m.seq,a.kind FROM messages m JOIN actors a ON a.id=m.author_id WHERE m.id=?", (message["id"],)).fetchone()
        if sent["kind"] == "agent":
            from . import action_notices
            action_notices.edited(db, message, sent["seq"])
        below = _counted_handed(sent["kind"], sent["seq"],
                                db.execute("SELECT coalesce(max(seq),0) FROM message_edit_horizon").fetchone()[0], _agent_from(db))
        exposed = [agent for agent in reader_agents if below or db.execute(
            "SELECT 1 FROM message_exposures WHERE actor_id=? AND message_id=?", (agent, message["id"])).fetchone()]
        for agent in asked:
            # One delivery carries the new words and the question, so it replaces any correction.
            for row in self._pending_corrections(db, agent, message["id"]):
                self._acknowledge(db, agent, row)
            self._settle_held_corrections(db, agent, message["id"])
            self._ask_from_edit(db, message, agent, edited_ms)
        exposed = [agent for agent in exposed if agent not in asked]
        for agent in exposed:
            # A newer correction settles the agent's older one, pending or held.
            for row in self._pending_corrections(db, agent, message["id"]):
                self._acknowledge(db, agent, row)
            self._settle_held_corrections(db, agent, message["id"])
            delivery_id = self._queue_delivery(db, message["id"], agent, message["topic_id"], {"correction": None}, revision=number)
            if db.execute("SELECT state FROM deliveries WHERE id=?", (delivery_id,)).fetchone()[0] == "pending":
                # A correction queued held is announced when it is released.
                self._change(db, "actor", agent, "delivery", delivery_id, 1)
        # An agent that can no longer read the message keeps no correction of it; an unexposed reader keeps its own.
        for row in db.execute("SELECT d.* FROM deliveries d JOIN delivery_groups g ON g.id=d.group_id "
                              "WHERE d.message_id=? AND d.state='pending' AND g.kind='correction' AND g.active=1", (message["id"],)).fetchall():
            if row["recipient_id"] not in reader_agents:
                self._acknowledge(db, row["recipient_id"], row)
        for row in db.execute("SELECT DISTINCT d.recipient_id FROM deliveries d JOIN delivery_groups g ON g.id=d.group_id "
                              "WHERE d.message_id=? AND d.state='held' AND g.kind='correction'", (message["id"],)).fetchall():
            if row[0] not in reader_agents:
                self._settle_held_corrections(db, row[0], message["id"])
        # An agent's edit makes the message unread again for each person who had read it, and keeps what they had
        # read, so their page shows it struck through beside the new words (item 614). A person's edit does neither.
        unread_again = self._unread_again(db, message, readers, current) if self._actor_kind(db, actor) == "agent" else 0
        for reader in readers:
            self._change(db, "actor", reader, "edit", message["id"], number)
            if links_changed:
                self._change(db, "actor", reader, "topic_links", message["topic_id"], number)
            if echo is not None and self._actor_kind(db, reader) == "human":
                # A substantive edit may bring a reply outside the loaded
                # window into a dossier already drawn in this topic.
                self._change(db, "actor", reader, "edit_placement", message["topic_id"] + "/" + message["id"], number)
        refresh_version = self._complete_refresh(db, actor, message, "message_refresh", number)
        topic_affected = []
        public_and_released = message["private_to"] is None and not is_held(db, message["id"], edited_ms)
        if asked or public_and_released:
            from .ordinary_landing import review_verdict_advance
            topic = db.execute("SELECT * FROM topics WHERE id=?", (message["topic_id"],)).fetchone()
            if topic is not None:
                if public_and_released:
                    review_verdict_advance(self, db, actor, topic, message["id"], edited_ms)
                if asked:
                    from . import dossier_wakes
                    if dossier_wakes.enabled(db, topic["workspace_id"]):
                        dossier_wakes.record_edit(db, topic["workspace_id"], message["id"], asked)
                        version = self._touch_topic(db, topic)
                        topic_affected.append({"kind": "topic", "id": topic["id"], "version": version})
        if asked:
            result["asked"] = asked
        return (dict(result, corrections=len(exposed), unread_again=unread_again),
                [{"kind": "message", "id": message["id"], "version": number}] +
                linked_cover + topic_affected +
                ([{"kind": "acts", "id": message["topic_id"], "version": refresh_version}] if refresh_version else []))

    def _asked_by_edit(self, db, actor, message, before, after, names):
        """Validate the page's choices against the saved words and current recipients."""
        from . import addressing
        from .contract import LIMITS

        if self._actor_kind(db, actor) != "human" or message["private_to"] is not None:
            raise Refusal("INVALID_ARGUMENT", "Only a person's public message can ask someone new when it is edited")
        if not isinstance(names, list) or len(names) > LIMITS["recipients"]:
            raise Refusal("INVALID_ARGUMENT", "Name the agents this edit asks")
        names = list(dict.fromkeys(_identifier(name, "agent_id") for name in names))
        if not names:
            return []
        members = addressing.topic_members(db, message["topic_id"], actor)
        added = set(addressing.prose_names(after, members)) - set(addressing.prose_names(before, members))
        for name in names:
            if name not in added or self._actor_kind(db, name) != "agent":
                raise Refusal("INVALID_ARGUMENT", "An edit asks only agents whose name it adds")
        original = db.execute("SELECT addressees FROM messages WHERE id=?", (message["id"],)).fetchone()
        sent = {row[0] for row in db.execute(
            "SELECT d.recipient_id FROM deliveries d INDEXED BY ordinary_message_delivery CROSS JOIN delivery_reasons r ON r.delivery_id=d.id "
            "WHERE d.message_id=? AND d.revision=1 AND d.answer_id IS NULL AND r.reason='addressed'", (message["id"],))}
        sent.update(json.loads(original["addressees"]))
        return [name for name in names if name not in sent]

    def _ask_from_edit(self, db, message, agent, now):
        """Send the message to the agent by name. It stays a delivery of the first revision, which shows the latest words:
        a later one is a correction, and an agent is told a correction is not a question."""
        seq = db.execute("SELECT seq FROM messages WHERE id=?", (message["id"],)).fetchone()[0]
        db.execute("INSERT OR IGNORE INTO message_addressees VALUES (?,?,?)", (message["topic_id"], agent, seq))
        row = db.execute("SELECT d.*,g.active FROM deliveries d INDEXED BY ordinary_message_delivery JOIN delivery_groups g ON g.id=d.group_id "
                         "WHERE d.message_id=? AND d.recipient_id=? AND d.revision=1 AND d.answer_id IS NULL", (message["id"], agent)).fetchone()
        if row is None:
            delivery_id = self._queue_delivery(db, message["id"], agent, message["topic_id"], {"addressed": None})
        else:
            db.execute("INSERT INTO delivery_groups(recipient_id,kind,topic_id,participant_epoch) VALUES (?,'direct','',0) ON CONFLICT DO NOTHING", (agent,))
            group = db.execute("SELECT id FROM delivery_groups WHERE recipient_id=? AND kind='direct' AND topic_id='' AND participant_epoch=0", (agent,)).fetchone()[0]
            delivery_id = self._renew_agent_delivery(db, message, agent, row, group, "addressed", now)
        if not holding(db, message["id"]):
            self._change(db, "actor", agent, "delivery", delivery_id, 1)
        from .health_watchers import watch_edit
        watch_edit(db, message["id"], agent, now)

    def _unread_again(self, db, message, readers, revision):
        """For each person among the readers who had read the message when its agent author edited it (item 614):
        their delivery of its first revision is settled (by reading it on screen, a read-through, a reply, a 👍 or an
        ack). Keeps the revision they had read, so they see the words it took away struck through. Only a delivery
        that counts as New for the person is made pending again. Returns how many people it made unread again."""
        from .topic_reading import sent_to_person

        row = db.execute("SELECT m.seq,m.addressees,p.author_id AS answers FROM messages m LEFT JOIN messages p ON p.id=m.reply_to WHERE m.id=?",
                         (message["id"],)).fetchone()
        addressees = json.loads(row["addressees"])
        count = 0
        for reader in readers:
            if self._actor_kind(db, reader) != "human":
                continue
            delivery = db.execute("SELECT d.id,d.seq,d.group_id,d.state,g.active FROM deliveries d JOIN delivery_groups g ON g.id=d.group_id "
                                  "WHERE d.message_id=? AND d.recipient_id=? AND d.revision=1", (message["id"], reader)).fetchone()
            if delivery is None or delivery["state"] != "acknowledged":
                continue
            db.execute("INSERT INTO message_exposures(actor_id,message_id,revision) VALUES (?,?,?) "
                       "ON CONFLICT(actor_id,message_id) DO UPDATE SET revision=max(revision,excluded.revision)", (reader, message["id"], revision))
            between = bool(addressees) and reader not in addressees and reader != row["answers"]
            if between or not delivery["active"]:
                continue
            if not addressees and not db.execute(
                "SELECT " + sent_to_person(":reader") + " FROM messages m WHERE m.id=:id",
                {"reader": reader, "id": message["id"]}).fetchone()[0]:
                continue
            db.execute("UPDATE deliveries SET state='pending' WHERE id=?", (delivery["id"],))
            db.execute("UPDATE delivery_groups SET pending_count=pending_count+1,first_pending_seq=min(coalesce(first_pending_seq,?),?) WHERE id=?",
                       (delivery["seq"], delivery["seq"], delivery["group_id"]))
            self._eligibility_changed(db, reader, 1)
            self._change(db, "actor", reader, "delivery", delivery["id"], 1)
            # This genuinely new unread ends the reader's saved boundary.
            # Clear the saved boundary and admit the dossier at the top;
            # reading the message later must not hide its dossier again.
            from .dossier_order import raise_to_top
            from .stacks import stack_positions
            position = stack_positions(db, reader, [message])[message["id"]]
            if position["below"]:
                back = self._brought_back(db, reader, message)
                trashed = position.get("trashed", False)
                if not trashed:
                    raise_to_top(db, reader, message["topic_id"], back["root"]["id"], row["seq"])
                self._record_act(db, "aside", back["root"], reader, reader,
                                 {"through": None}, back["aside_revision"], order=trashed)
            count += 1
        return count

    def _settle_held_corrections(self, db, agent, message_id):
        """Settle the agent's corrections of a message that are held (it is still open in Edit on another device). A held
        row is counted nowhere, so settling it is its state alone, with the change an acknowledgment writes."""
        for (delivery_id,) in db.execute("SELECT d.id FROM deliveries d JOIN delivery_groups g ON g.id=d.group_id WHERE d.message_id=? "
                                         "AND d.recipient_id=? AND d.state='held' AND g.kind='correction'", (message_id, agent)).fetchall():
            db.execute("UPDATE deliveries SET state='acknowledged' WHERE id=?", (delivery_id,))
            self._change(db, "actor", agent, "delivery", delivery_id, 2)

    # Edit sessions (docs/message-edit.md, slice 2) ----------------------------------------------------------------------

    def _session_change(self, db, message, revision):
        """The actor-scope change a page hears when the session of its author's message moves."""
        self._change(db, "actor", message["author_id"], "edit_session", message["id"], revision)

    def _end_session(self, db, message, session, state):
        """End an open session as saved or closed: its draft goes; returns its new revision."""
        revision = session["revision"] + 1
        db.execute("UPDATE message_edit_sessions SET state=?,draft='',revision=? WHERE message_id=?", (state, revision, message["id"]))
        self._session_change(db, message, revision)
        return revision

    def _command_message_edit_open(self, db, actor, envelope):
        """Open the message's one edit session on this device's holder, or take it over from another device, and hold
        the message from agents. A session that was saved or closed starts again from the current words; an open one,
        held or lapsed, keeps its draft and base, so any device resumes it. Only a person opens one (ONLY_PEOPLE)."""
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"message_id"} or set(args) != {"holder"}:
            raise Refusal("INVALID_ARGUMENT", SESSION_ARGUMENTS)
        holder = _identifier(args["holder"], "holder")
        message = self._editable(db, actor, target["message_id"])
        from . import delivery
        now = delivery._now_ms()
        words_now, current, _ = current_words(db, message["id"], plain=True)
        session = db.execute("SELECT * FROM message_edit_sessions WHERE message_id=?", (message["id"],)).fetchone()
        if session is None or session["state"] != "open":
            revision, taken = (session["revision"] + 1 if session else 1), False
            db.execute("INSERT INTO message_edit_sessions(message_id,actor_id,holder,revision,base_revision,draft,state,renewed_ms,released_ms) "
                       "VALUES (?,?,?,?,?,?,'open',?,NULL) ON CONFLICT(message_id) DO UPDATE SET actor_id=excluded.actor_id,holder=excluded.holder,"
                       "revision=excluded.revision,base_revision=excluded.base_revision,draft=excluded.draft,state='open',"
                       "renewed_ms=excluded.renewed_ms,released_ms=NULL",
                       (message["id"], actor, holder, revision, current, words_now, now))
            self._hold(db, message["id"])
        else:
            revision, taken = session["revision"] + 1, session["holder"] != holder
            db.execute("UPDATE message_edit_sessions SET holder=?,renewed_ms=?,revision=?,released_ms=NULL WHERE message_id=?",
                       (holder, now, revision, message["id"]))
            if session["released_ms"] is not None:
                # A lapse that was released: open again, it holds again.
                self._hold(db, message["id"])
        self._session_change(db, message, revision)
        row = db.execute("SELECT * FROM message_edit_sessions WHERE message_id=?", (message["id"],)).fetchone()
        base_words = words_at(db, message["id"], row["base_revision"], plain=True)[0]
        from .addressing import topic_members
        original = db.execute("SELECT addressees FROM messages WHERE id=?", (message["id"],)).fetchone()
        display = {"id": message["id"], "revision": current, "author_kind": "human",
                   "addressees": json.loads(original["addressees"]), "whisper": message["private_to"] is not None}
        edit_ask_fields(db, [display], actor)
        members = [{"id": member, "name": name, "kind": kind}
                   for member, name, kind in topic_members(db, message["topic_id"], actor, with_kind=True)]
        return {"message_id": message["id"], "session_revision": revision, "holder": holder, "taken": taken,
                "base_revision": row["base_revision"], "base_words": base_words, "draft": row["draft"], "revision": current,
                "words": words_now, "renewed_ms": now, "hold_ms": _hold_ms(), "mention_members": members,
                "added_edit_asks": display.get("added_edit_asks", [])}, []

    def _command_message_edit_draft(self, db, actor, envelope):
        """Keep the edit's draft in Core; each save renews the hold, and one after a released lapse holds again."""
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"message_id"} or set(args) != {"holder", "body", "base_revision"}:
            raise Refusal("INVALID_ARGUMENT", DRAFT_ARGUMENTS)
        # 1. The size refusal is recorded, before access, as message.edit's is.
        body = _body(args["body"])
        holder = _identifier(args["holder"], "holder")
        message = self._editable(db, actor, target["message_id"])
        session = db.execute("SELECT * FROM message_edit_sessions WHERE message_id=?", (message["id"],)).fetchone()
        if session is None or session["state"] != "open":
            raise Refusal("EDIT_CLOSED", CLOSED, recorded=False)
        if session["holder"] != holder:
            raise Refusal("EDIT_TAKEN", TAKEN, recorded=False)
        _revision(envelope["expected"], "session_revision", session["revision"])
        _, current, _ = current_words(db, message["id"], plain=True)
        base = args["base_revision"]
        if isinstance(base, bool) or not isinstance(base, int) or not 1 <= base <= current:
            raise Refusal("INVALID_ARGUMENT", BASE)
        from . import delivery
        now = delivery._now_ms()
        revision = session["revision"] + 1
        db.execute("UPDATE message_edit_sessions SET draft=?,base_revision=?,renewed_ms=?,revision=?,released_ms=NULL WHERE message_id=?",
                   (body, base, now, revision, message["id"]))
        if session["released_ms"] is not None:
            self._hold(db, message["id"])
        self._session_change(db, message, revision)
        return {"message_id": message["id"], "session_revision": revision, "renewed_ms": now}, []

    def _command_message_edit_close(self, db, actor, envelope):
        """End the edit without saving, by its holder, and release the hold. With no open session nothing changes."""
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"message_id"} or set(args) != {"holder"}:
            raise Refusal("INVALID_ARGUMENT", SESSION_ARGUMENTS)
        holder = _identifier(args["holder"], "holder")
        message = self._editable(db, actor, target["message_id"], reached=False)
        session = db.execute("SELECT * FROM message_edit_sessions WHERE message_id=?", (message["id"],)).fetchone()
        if session is None or session["state"] != "open":
            return {"message_id": message["id"], "closed": False}, []
        if session["holder"] != holder:
            # The other device still holds the message: nothing is released.
            raise Refusal("EDIT_TAKEN", TAKEN, recorded=False)
        from . import delivery
        revision = self._end_session(db, message, session, "closed")
        self._release(db, message["id"], delivery._now_ms())
        return {"message_id": message["id"], "closed": True, "session_revision": revision}, []

    def _hold(self, db, message_id):
        """Holding begins: every unsettled agent delivery of the message moves from 'pending' to 'held', the same row,
        uncounted as an acknowledgment uncounts it. It is not an acknowledgment: no change, no operation, nothing
        settled or read through, no wake answered. To the scheduler it is a departure (_eligibility_changed)."""
        self._refresh_files_on_messages(db, [message_id])
        self._announce_message_files(db, [message_id])
        for row in db.execute("SELECT d.id,d.recipient_id,d.group_id,g.active FROM deliveries d JOIN delivery_groups g ON g.id=d.group_id "
                              "JOIN actors a ON a.id=d.recipient_id WHERE d.message_id=? AND d.state='pending' AND a.kind='agent' ORDER BY d.seq",
                              (message_id,)).fetchall():
            db.execute("UPDATE deliveries SET state='held' WHERE id=?", (row["id"],))
            if row["active"]:
                head = db.execute("SELECT seq FROM deliveries INDEXED BY pending_group_deliveries WHERE group_id=? AND state='pending' ORDER BY seq LIMIT 1",
                                  (row["group_id"],)).fetchone()
                db.execute("UPDATE delivery_groups SET pending_count=pending_count-1,first_pending_seq=? WHERE id=?",
                           (head[0] if head else None, row["group_id"]))
                self._eligibility_changed(db, row["recipient_id"], -1)

    def _release(self, db, message_id, now):
        """Holding ends (the holder's Save or close, or a lapse a write observed): each held delivery of the message is
        the same row again, pending, counted as an arrival, and handed back: a turn that was told of it before the hold
        is told again, and it is due now, or when a live claim ends. Returns how many rows it released."""
        if db.execute("UPDATE message_edit_sessions SET released_ms=? WHERE message_id=? AND released_ms IS NULL", (now, message_id)).rowcount == 0:
            return 0
        self._refresh_files_on_messages(db, [message_id])
        self._announce_message_files(db, [message_id])
        rows = db.execute("SELECT d.*,g.active FROM deliveries d JOIN delivery_groups g ON g.id=d.group_id "
                          "WHERE d.message_id=? AND d.state='held' ORDER BY d.seq", (message_id,)).fetchall()
        lowest, released = {}, 0
        for row in rows:
            if not self._retirement_copy_readable(db, row):
                self._cancel_delivery_copy(db, row)
                continue
            released += 1
            db.execute("UPDATE deliveries SET state='pending' WHERE id=?", (row["id"],))
            if row["active"]:
                db.execute("UPDATE delivery_groups SET pending_count=pending_count+1,first_pending_seq=min(coalesce(first_pending_seq,?),?) WHERE id=?",
                           (row["seq"], row["seq"], row["group_id"]))
                self._eligibility_changed(db, row["recipient_id"], 1, row["seq"])
                lowest[row["recipient_id"]] = min(row["seq"], lowest.get(row["recipient_id"], row["seq"]))
            self._change(db, "actor", row["recipient_id"], "delivery", row["id"], 1)
        for recipient, seq in sorted(lowest.items()):
            self._rearm_released_deliveries(db, recipient, seq, now)
        return released

    def _release_lapsed(self, db, now):
        """Release every session that is holding and has lapsed by now. Returns how many it released."""
        lapsed = db.execute("SELECT message_id FROM message_edit_sessions INDEXED BY held_sessions WHERE state='open' AND released_ms IS NULL "
                            "AND renewed_ms<=? ORDER BY renewed_ms,message_id", (now - _hold_ms(),)).fetchall()
        for (message_id,) in lapsed:
            self._release(db, message_id, now)
        return len(lapsed)

    def _actor_kind(self, db, actor):
        row = db.execute("SELECT kind FROM actors WHERE id=?", (actor,)).fetchone()
        return row["kind"] if row else None

    def _pending_corrections(self, db, agent, message_id=None):
        """The agent's pending corrections in its active correction group, of one message or of every one."""
        return db.execute("SELECT d.* FROM delivery_groups g CROSS JOIN deliveries d INDEXED BY pending_group_deliveries "
                          "ON d.group_id=g.id AND d.state='pending' WHERE g.recipient_id=? AND g.kind='correction' AND g.active=1"
                          + (" AND d.message_id=?" if message_id is not None else ""),
                          (agent,) + ((message_id,) if message_id is not None else ())).fetchall()

    def _correction_readable(self, db, actor, row):
        """Ordinary deliveries keep their addressed reach. Corrections and answer receipts require current source access."""
        if row["revision"] == 1 and row['answer_id'] is None:
            return True
        try:
            self._message_access(db, actor, row["message_id"])
        except Refusal:
            return False
        return True

    def _settle_unreadable_corrections(self, db, actor):
        """In the write that takes a message from the actor, settle corrections and answer receipts it can no longer read,
        so no count, wake or notice keeps them; the wake's claim does the same before it hands work (runner.py).
        The walk is the actor's own pending corrections and answers. Returns how many it settled."""
        settled = 0
        answers = db.execute("SELECT d.* FROM delivery_groups g CROSS JOIN deliveries d INDEXED BY pending_group_deliveries "
                             "ON d.group_id=g.id AND d.state='pending' WHERE g.recipient_id=? AND g.kind='answer' AND g.active=1", (actor,)).fetchall()
        for row in self._pending_corrections(db, actor) + answers:
            if not self._correction_readable(db, actor, row):
                self._acknowledge(db, actor, row)
                settled += 1
        # Retractions use the same durable correction lifecycle, with their own
        # typed identity. Membership changes and wake claims share this owner.
        rows = db.execute("SELECT d.* FROM delivery_groups g CROSS JOIN deliveries d INDEXED BY pending_group_deliveries "
                          "ON d.group_id=g.id AND d.state='pending' WHERE g.recipient_id=? AND g.kind='retraction' AND g.active=1",
                          (actor,)).fetchall()
        for row in rows:
            if not self._retraction_readable(db, actor, row):
                self._acknowledge(db, actor, row)
                settled += 1
        # A retirement handoff queues a direct copy. Seek pending copies by
        # group so a cancelled subscription never walks its delivery history.
        # Held copies leave the pending index until the edit ends.
        copies = db.execute(
            "SELECT d.*,g.active FROM delivery_groups g "
            "CROSS JOIN deliveries d INDEXED BY pending_group_deliveries ON d.group_id=g.id AND d.state='pending' "
            "CROSS JOIN delivery_reasons r ON r.delivery_id=d.id AND r.reason='retirement' "
            "WHERE g.recipient_id=:actor AND d.recipient_id=:actor AND g.kind='direct' AND g.active=1 "
            "UNION ALL SELECT d.*,g.active FROM deliveries d INDEXED BY recipient_deliveries "
            "JOIN delivery_reasons r ON r.delivery_id=d.id AND r.reason='retirement' "
            "JOIN delivery_groups g ON g.id=d.group_id "
            "WHERE d.recipient_id=:actor AND d.state='held' AND g.active=1", {"actor": actor}).fetchall()
        for row in copies:
            if not self._retirement_copy_readable(db, row):
                self._cancel_delivery_copy(db, row)
                settled += 1
        return settled
