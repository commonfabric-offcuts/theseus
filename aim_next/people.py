"""Private person-to-person topics and the reader's background People list."""

from __future__ import annotations

from collections import Counter
import sqlite3
import uuid

from .colors import _offered
from .contract import Refusal, _bounded_page, _identifier, _json, _prefix
from .whispers import VISIBLE


PEOPLE_WORKSPACE = "w-people"


def _check_reserved(db):
    # A legacy outcome must never be treated as a private one. Checking the
    # original tables is read-only on upgrade and rollback.
    if db.execute("SELECT 1 FROM workspaces WHERE id=?", (PEOPLE_WORKSPACE,)).fetchone():
        raise sqlite3.IntegrityError("The reserved People outcome ID is already in use")


def _ensure_workspace(db):
    from .health import HEALTH_ACTOR, Health

    # This happens inside the same transaction as the first pair. No ordinary
    # workspace.create, membership or standing conversation is involved.
    if not Health._health_author(db):
        raise Refusal("FORBIDDEN", "Private topics require the disabled Theseus system account")
    current = db.execute("SELECT owner_id,coordinator_id FROM workspaces WHERE id=?", (PEOPLE_WORKSPACE,)).fetchone()
    if current is None:
        db.execute("INSERT INTO workspaces(id,owner_id,title,purpose,version) VALUES (?,?,'People','',1)",
                   (PEOPLE_WORKSPACE, HEALTH_ACTOR))
    elif tuple(current) != (HEALTH_ACTOR, None) or db.execute(
            "SELECT 1 FROM workspace_members WHERE workspace_id=?", (PEOPLE_WORKSPACE,)).fetchone():
        raise Refusal("FORBIDDEN", "The People outcome cannot be shared")


PEOPLE_SCHEMA = [
    "CREATE TABLE dm_pairs (actor_a TEXT NOT NULL REFERENCES actors(id), "
    "actor_b TEXT NOT NULL REFERENCES actors(id), topic_id TEXT NOT NULL UNIQUE REFERENCES topics(id), "
    "PRIMARY KEY(actor_a,actor_b), CHECK(actor_a<actor_b))",
    "CREATE INDEX author_messages ON messages(author_id,seq)",
]
PEOPLE_UP = PEOPLE_SCHEMA + [_check_reserved]
PEOPLE_DOWN = ("DROP INDEX author_messages", "DROP TABLE dm_pairs")
PEOPLE_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM workspaces WHERE id='w-people')"


def reader_title(db, reader, workspace, topic_id, stored, *, preview=False):
    """Keep the common topic path free of extra reads. Never change stored writing."""
    if workspace != PEOPLE_WORKSPACE:
        return stored
    name = "substr(CAST(a.name AS BLOB),1,1025)" if preview else "a.name"
    row = db.execute(
        f"SELECT {name} FROM dm_pairs p JOIN actors a ON a.id=CASE "
        "WHEN p.actor_a=? THEN p.actor_b WHEN p.actor_b=? THEN p.actor_a END WHERE p.topic_id=?",
        (reader, reader, topic_id)).fetchone()
    if not row:
        return stored
    return _prefix(row[0])[0] if preview else row[0]


# Drive both arms from the reader. A private topic always has two active
# participants, so the same indexed walk also finds every DM in either direction.
_DIRECTORY = """
    WITH contacts(person,dm) AS (
        SELECT member.actor_id,NULL FROM workspace_members mine INDEXED BY actor_workspaces
        CROSS JOIN workspace_members member ON member.workspace_id=mine.workspace_id
        WHERE mine.actor_id=:reader
        UNION ALL
        SELECT member.actor_id,p.topic_id FROM topic_participants mine INDEXED BY participant_topics
        CROSS JOIN topic_participants member ON member.topic_id=mine.topic_id AND member.active=1
        LEFT JOIN dm_pairs p ON p.topic_id=mine.topic_id
        WHERE mine.actor_id=:reader AND mine.active=1
    )
    SELECT a.id,substr(CAST(a.name AS BLOB),1,1025) AS name_prefix,c.color,max(dm) AS dm_topic_id
    FROM contacts CROSS JOIN actors a ON a.id=person
    LEFT JOIN color_choices c ON c.actor_id=:reader AND c.subject_id=a.id
    WHERE person<>:reader AND a.kind='human' AND a.enabled=1
    GROUP BY person ORDER BY person LIMIT 50
"""


class People:
    def _command_dm_open(self, db, actor, envelope):
        args = envelope["args"]
        if envelope["target"] or set(args) != {"person_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name one person to message")
        person = _identifier(args["person_id"], "person_id")
        pair = tuple(sorted((actor, person)))
        people = db.execute("SELECT name FROM actors WHERE id IN (?,?) AND kind='human' AND enabled=1 "
                            "ORDER BY id", pair).fetchall()
        if len(people) != 2:
            raise Refusal("FORBIDDEN", "A private topic needs two different people")
        current = db.execute("SELECT topic_id FROM dm_pairs WHERE actor_a=? AND actor_b=?", pair).fetchone()
        if current:
            return {"topic_id": current[0]}, []
        _ensure_workspace(db)
        topic_id = "t-" + uuid.uuid4().hex
        title = " & ".join(row[0] for row in people)
        self._open_topic(db, actor, topic_id, PEOPLE_WORKSPACE, title, list(pair),
                         Refusal("EMPTY_TITLE", "A private topic needs a title"))
        db.execute("INSERT INTO dm_pairs(actor_a,actor_b,topic_id) VALUES (?,?,?)", (*pair, topic_id))
        return {"topic_id": topic_id}, [{"kind": "topic", "id": topic_id, "version": 0}]

    def _dm_refused(self, topic):
        if topic["workspace_id"] == PEOPLE_WORKSPACE:
            raise Refusal("FORBIDDEN", "A private topic stays between its two people")

    def _view_people(self, db, actor, args):
        rows = db.execute(_DIRECTORY, {"reader": actor}).fetchall()
        ids = [row["id"] for row in rows]
        waiting, pending = Counter(), {}
        if ids:
            for _, authors, _ in self._waiting_dossiers(db, actor, asks_only=True, ask_authors=ids):
                for author, sources in authors.items():
                    waiting[author] += len(sources)
            pending = dict(db.execute(
                "SELECT m.author_id,count(*) FROM deliveries d INDEXED BY recipient_deliveries "
                "CROSS JOIN delivery_groups g ON g.id=d.group_id AND g.active=1 "
                "CROSS JOIN messages m ON m.id=d.message_id "
                "WHERE d.recipient_id=:actor AND d.state='pending' AND " + VISIBLE +
                " AND m.author_id IN (SELECT value FROM json_each(:people)) GROUP BY m.author_id",
                {"actor": actor, "people": _json(ids)}))

        def item(row):
            name, _ = _prefix(row["name_prefix"])
            parts = name.split()
            initials = parts[0][0] if parts else ""
            if len(parts) > 1:
                initials += parts[-1][0]
            return {"id": row["id"], "name": name, "initials": initials.upper(), "color": _offered(row["color"]),
                    "dm_topic_id": row["dm_topic_id"], "asks_waiting": waiting[row["id"]],
                    "new": pending.get(row["id"], 0)}

        return _bounded_page({"instance_id": self.instance_id}, rows, 50, item, "id")
