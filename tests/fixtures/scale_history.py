from __future__ import annotations

"""A synthetic, reproducible message and Notebook history for scale checks."""

from contextlib import closing
from dataclasses import asdict, dataclass
import json
import random

from aim_next.sqlite_runtime import sqlite3

from .scale_1250 import Seed, open_seed, seed_ledger


@dataclass(frozen=True)
class Shape:
    messages: int = 30_000
    notebooks: int = 14_800
    topics: int = 181
    target_messages: int = 6_235
    random_seed: int = 162

    def __post_init__(self):
        if self.topics < 2 or self.notebooks < 1 or not 31 <= self.target_messages <= self.messages - self.topics + 1:
            raise ValueError("Use at least two topics, one Notebook page, and 31 messages in the busy topic. Each other topic needs an opening.")


SUBJECTS = ("river sampling", "storm tracking", "inventory", "harbor mapping", "workshop repairs", "trail access",
            "water quality", "solar monitoring", "visitor counts", "road drainage", "power testing", "radio coverage",
            "greenhouse trials", "warehouse checks", "wind calibration", "medical supply", "bridge inspection")
LOCATIONS = ("north station", "service yard", "upper valley", "island depot", "west crossing", "pine ridge",
             "harbor office", "market hall", "river path", "storage annex", "orchard gate", "lower intake")
MEASURES = ("temperature readings", "daily totals", "control samples", "battery logs", "sound levels", "equipment records",
            "trail counters", "flow readings", "survey marks", "pressure gauges", "delivery receipts", "weather records")
ACTIONS = ("repeat the check before the morning handoff", "compare the baseline against last week's readings",
           "check the missing entries with the next crew", "retake the measurements after the equipment warms up",
           "verify the dates and attach the signed worksheet", "move the next inspection outside the evening window",
           "leave the previous settings in place until the supervisor checks the logs",
           "walk the same route with a second person and note any changed conditions")
MESSAGE_LENGTHS = (1, 1, 2, 2, 4, 6, 12, 22)
CARD_LENGTHS = (3, 5, 9, 14, 24)
REPLY_SHARE = .77
REACTION_SHARE = .13
CONTENT = {"message_paragraphs": list(MESSAGE_LENGTHS), "card_paragraphs": list(CARD_LENGTHS),
           "reply_share": REPLY_SHARE, "reaction_share": REACTION_SHARE}


def notes(randomizer, paragraphs):
    text = []
    for _ in range(paragraphs):
        subject = randomizer.choice(SUBJECTS)
        place = randomizer.choice(LOCATIONS)
        measure = randomizer.choice(MEASURES)
        action = randomizer.choice(ACTIONS)
        recorded = randomizer.randrange(1, 1_000_000)
        text.append(f"The {subject} team met at the {place} and reviewed the {measure} in record {recorded}. "
                    f"We agreed to {action}. The previous observations remain in the ledger. "
                    f"Please record the date and crew on the next sheet so the following shift can repeat the check.")
    return "\n\n".join(text)


class History(Seed):
    target_topic = "target"
    target_last = False
    team = ("reader", "worker")

    def __init__(self, root, shape=Shape()):
        self.shape = shape
        self.randomizer = random.Random(shape.random_seed)
        self.reactions = 0
        super().__init__(root, count=shape.target_messages)

    def populate(self):
        self.command("workspace.create", {"id": "w", "title": "Synthetic field operations", "team": list(self.team)})
        other = [f"field-{n:03}" for n in range(self.shape.topics - 1)]
        weights = [self.randomizer.randrange(1, 13) for _ in other]
        budget = self.shape.messages - self.shape.target_messages - len(other)
        total = sum(weights)
        allocations = [1 + budget * w // total for w in weights]
        for n in range(self.shape.messages - self.shape.target_messages - sum(allocations)):
            allocations[n] += 1
        if not self.target_last:
            self.first = self.target_history()
        for topic, count in zip(other, allocations):
            self.history(topic, count)
        if self.target_last:
            self.first = self.target_history()
        topics = [self.target_topic, *other]
        for n in range(self.shape.notebooks):
            topic = topics[n % len(topics)]
            subject = self.randomizer.choice(SUBJECTS)
            cards = []
            for card in range(2 + n % 3):
                marker = {"id": f"c-{n * 4 + card + 1:032x}", "aliases": [], "color": None}
                title = f"{subject.capitalize()} · {card + 1}"
                words = notes(self.randomizer, self.randomizer.choice(CARD_LENGTHS))
                cards.append(f"## {title}\n\n{words}\n\n<!-- theseus-card: {json.dumps(marker)} -->")
            self.command("memory.create", {"title": f"{subject.capitalize()} notebook {n}", "body": "\n\n".join(cards),
                                           "attachments": [], "references": []},
                         {"item_id": f"scale-page-{n}", "owner_scope": {"kind": "topic", "id": topic}},
                         {"item_revision": 0})
        self.dossiers = sum(row["reply_to"] is None for row in self.ledger)

    def target_history(self):
        return self.history(self.target_topic, self.shape.target_messages)

    def history(self, topic, count):
        randomizer = self.randomizer
        first = root = latest = self.topic(topic)
        for n in range(1, count):
            parent = (latest if randomizer.random() < .2 else root) if randomizer.random() < REPLY_SHARE else None
            author = "owner" if randomizer.random() < .62 else "reader"
            body = notes(randomizer, randomizer.choice(MESSAGE_LENGTHS))
            if topic == self.target_topic:
                body = "Visible release 29\n\n" + body if n == count - 1 else "Historical release log\n\n" + body
            latest = self.post(topic, body, parent, actor=author)
            if parent is None:
                root = latest
            if randomizer.random() < REACTION_SHARE:
                self.command("message.thumb", {"thumbed": True}, {"message_id": latest}, {"thumb_revision": 0},
                             actor="reader" if author == "owner" else "owner")
                self.reactions += 1
        return first

    def save(self):
        super().save(production_shape={"version": 2, **asdict(self.shape), "content": CONTENT}, reactions=self.reactions)


def verify_history(root, *, check_reader=True):
    root, ledger = seed_ledger(root)
    shape = dict(ledger["production_shape"])
    assert shape.pop("version") == 2 and shape.pop("content") == CONTENT, "Rebuild the fixture with the current shape"
    expected = Shape(**shape)
    target = [row for row in ledger["messages"] if row["topic_id"] == "target"]
    with closing(sqlite3.connect((root / "instance.sqlite3").as_uri() + "?mode=ro", uri=True)) as db:
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert not db.execute("PRAGMA foreign_key_check").fetchall()
        messages = db.execute("SELECT id,seq,topic_id,reply_to,body FROM messages ORDER BY seq")
        for (id_, seq, topic, parent, body), want in zip(messages, ledger["messages"]):
            assert (id_, seq, topic, parent, body) == (want["id"], want["seq"], want["topic_id"], want["reply_to"], want["body"])
        count, topics, replies, message_chars = db.execute(
            "SELECT count(*),count(DISTINCT topic_id),count(reply_to),sum(length(body)) FROM messages").fetchone()
        pages, page_chars, cards = db.execute(
            "SELECT count(*),sum(length(r.body)),sum((length(r.body)-length(replace(r.body,'<!-- theseus-card:','')))/18) "
            "FROM memory_items i JOIN memory_revisions r ON r.item_id=i.id AND i.current_revision=r.revision").fetchone()
        reactions = db.execute("SELECT count(*) FROM message_reactions").fetchone()[0]
        documents = dict(db.execute("SELECT source,count(*) FROM search_documents GROUP BY source"))
        version = db.execute("SELECT value FROM metadata WHERE key='schema_version'").fetchone()[0]
    assert count == expected.messages == len(ledger["messages"])
    assert len(target) == expected.target_messages and topics == expected.topics
    assert pages == expected.notebooks == documents["page"]
    assert documents["message"] == count and reactions == ledger["reactions"] and count - replies == ledger["dossiers"]
    frontier = [row["id"] for row in target[-30:]]
    if check_reader:
        store, _ = open_seed(root)
        page = store.view("reader", "topic_messages", {"topic_id": "target", "direction": "before", "limit": 30})
        assert [row["id"] for row in page["items"]] == frontier
    return {"parameters": ledger["production_shape"], "schema": version, "messages": count, "topics": topics,
            "replies": replies, "dossiers": count - replies, "reactions": reactions, "notebooks": pages, "cards": cards,
            "characters": {"messages": message_chars, "notebooks": page_chars},
            "search_documents": sum(documents.values()), "search_by_source": documents, "frontier": frontier, "verified": True}
