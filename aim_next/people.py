"""Private person-to-person topics and the reader's background People list."""

from __future__ import annotations

from collections import Counter
from itertools import zip_longest
import json
import sqlite3
import uuid

from .colors import _offered
from .contract import LIMITS, READABLE, Refusal, _bounded_page, _identifier, _json, _prefix
from .message_edit import mark, plain, revision, withheld, words
from .withdrawal import OWN_WITHDRAWN_ASK
from .topic_preview import opening
from .topic_reading import sent_to_person, unread_delivery
from .whispers import VISIBLE


PEOPLE_WORKSPACE = "w-people"
PERSON_ROWS = 50
AUTHOR_PAGE = 500
SHARED_TOPIC_WINDOW = 2000
WAITING_PARTS = ("waiting_on_me", "waiting_on_them")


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


def _pending_by_author(db, actor, people, human):
    """Count eligible deliveries, without personal marks or agent notices.

    As in _oldest_unread, decide once per subscription whether the directed
    index still describes its replies. A direct group spans topics, so check
    current access and archive state at the message's own topic.
    """
    from .delivery import INDEXED_SUBSCRIPTION, NAMED_OUTSIDE_LISTS

    directed = sent_to_person(":actor", creator="t.creator_id")
    return dict(db.execute(f"""
        WITH eligible AS MATERIALIZED (
            SELECT g.id,g.kind,
                CASE WHEN g.kind='direct' OR NOT :human OR t.creator_id=:actor THEN 'all'
                     WHEN {INDEXED_SUBSCRIPTION} THEN 'indexed' ELSE 'live' END AS mode
            FROM delivery_groups g INDEXED BY eligible_groups
            LEFT JOIN topics t ON t.id=g.topic_id
            WHERE g.recipient_id=:actor AND g.active=1 AND g.pending_count>0
              AND g.kind IN ('direct','subscription')
        ), pending AS (
            SELECT d.seq,g.kind,g.mode FROM eligible g
            CROSS JOIN deliveries d INDEXED BY pending_group_deliveries ON d.group_id=g.id
            WHERE g.mode<>'indexed' AND d.state='pending'
            UNION ALL
            SELECT dd.delivery_seq,g.kind,g.mode FROM eligible g
            CROSS JOIN directed_deliveries dd INDEXED BY pending_directed_group_deliveries ON dd.group_id=g.id
            WHERE g.mode='indexed' AND dd.state='pending' AND dd.unjoined_for_reader=1
        )
        SELECT m.author_id,count(*) FROM pending p
        CROSS JOIN deliveries d ON d.seq=p.seq
        CROSS JOIN messages m ON m.id=d.message_id
        CROSS JOIN topics t ON t.id=m.topic_id
        CROSS JOIN workspaces w ON w.id=t.workspace_id
        WHERE m.author_id IN (SELECT value FROM json_each(:people)) AND {VISIBLE} AND {READABLE}
          AND (t.archived=0 OR (p.kind='direct' AND {NAMED_OUTSIDE_LISTS}))
          AND (p.mode<>'live' OR {directed})
        GROUP BY m.author_id
    """, {"actor": actor, "people": _json(people), "human": human}))


def _person_id(db, reader, args):
    person = _identifier(args.get("person_id"), "person_id")
    if not db.execute("SELECT 1 FROM actors WHERE id=? AND id<>? AND kind='human' AND enabled=1",
                      (person, reader)).fetchone():
        raise Refusal("PERSON_NOT_FOUND", "Choose another person")
    return person


def _author_window(db, author, limit, before=None):
    condition = " AND seq<?" if before is not None else ""
    params = (author,) if before is None else (author, before)
    return db.execute("SELECT id,seq FROM messages INDEXED BY author_messages WHERE author_id=?"
                      + condition + " ORDER BY seq DESC LIMIT ?", (*params, limit)).fetchall()


def _person_messages(db, actor, ids, *, part=None):
    if not ids:
        return []
    scope = ""
    if part == "activity":
        scope = " AND t.workspace_id<>:people"
    elif part == "tells":
        scope = (" AND m.intent='tell' AND EXISTS (SELECT 1 FROM message_addressees recipient"
                 " WHERE recipient.topic_id=m.topic_id AND recipient.seq=m.seq AND recipient.actor_id=:actor)")
    return [row for row in db.execute(
        "SELECT m.id,m.seq,m.author_id,m.topic_id,m.sent_ms,m.addressees,m.go_ahead,"
        " t.workspace_id,substr(CAST(t.title AS BLOB),1,1025) AS topic_title,"
        " substr(CAST(w.title AS BLOB),1,1025) AS workspace_title "
        "FROM json_each(:ids) wanted CROSS JOIN messages m ON m.id=wanted.value "
        "CROSS JOIN topics t ON t.id=m.topic_id CROSS JOIN workspaces w ON w.id=t.workspace_id "
        "WHERE " + READABLE + " AND " + VISIBLE + scope +
        " AND NOT EXISTS (SELECT 1 FROM message_removals gone WHERE gone.message_id=m.id) ORDER BY m.seq DESC",
        {"actor": actor, "ids": _json(ids), "people": PEOPLE_WORKSPACE}) if not withheld(row["id"])]


def _person_previews(db, actor, ids):
    return {row["id"]: row for row in db.execute(
        "SELECT m.id," + revision() + " AS revision," + OWN_WITHDRAWN_ASK + " AS own_withdrawn,"
        "CASE WHEN gone.kind IS NULL THEN "
        + words(chars=1025, plain=True) + " ELSE '' END AS body,"
        " (SELECT substr(CAST(json_extract(a.value,'$.name') AS BLOB),1,1025) FROM message_acts a"
        " WHERE a.message_id=m.id AND a.kind='name' AND a.owner='' ORDER BY a.revision DESC LIMIT 1) AS name "
        "FROM json_each(:ids) wanted CROSS JOIN messages m ON m.id=wanted.value "
        "LEFT JOIN message_removals gone ON gone.message_id=m.id WHERE " + VISIBLE,
        {"actor": actor, "ids": _json(ids)}) if not withheld(row["id"])}


def _person_dossier_title(root, previews):
    from .dossier_feed import dossier_title

    source = previews.get(root)
    if source is None:
        return "Dossier"
    name = _prefix(source["name"])[0] if source["name"] else None
    body = _prefix(source["body"].encode("utf-8"))[0]
    return dossier_title(root, source["revision"], name, body, own_withdrawn=source["own_withdrawn"]) or "Dossier"


def _person_place(row, *, topic_title=None):
    return {"topic_id": row["topic_id"],
            "topic_title": _prefix(row["topic_title"])[0] if topic_title is None else topic_title,
            "workspace_id": row["workspace_id"], "workspace_title": _prefix(row["workspace_title"])[0]}


def _visible_names(db, people):
    return {row["id"]: _prefix(row["name"])[0] for row in db.execute(
        "SELECT a.id,substr(CAST(a.name AS BLOB),1,1025) AS name FROM json_each(?) wanted "
        "CROSS JOIN actors a ON a.id=wanted.value WHERE a.enabled=1", (_json(sorted(people)),))}


def _person_unread(db, actor, ids, human):
    return {row[0] for row in db.execute(
        "SELECT m.id FROM json_each(:ids) wanted CROSS JOIN messages m ON m.id=wanted.value "
        "CROSS JOIN deliveries d INDEXED BY ordinary_message_delivery ON d.message_id=m.id "
        "CROSS JOIN delivery_groups g ON g.id=d.group_id "
        "WHERE d.recipient_id=:actor AND d.answer_id IS NULL AND d.state='pending' AND m.author_id<>:actor "
        "AND g.active=1 AND ((g.kind IN ('subscription','dossier') AND g.topic_id=m.topic_id) "
        "OR (g.kind='direct' AND g.topic_id='' AND g.participant_epoch=0))"
        + unread_delivery("d.recipient_id", human=human) +
        " UNION ALL SELECT marks.message_id FROM json_each(:ids) wanted CROSS JOIN message_marks marks "
        "ON marks.message_id=wanted.value AND marks.actor_id=:actor WHERE marks.revision%2=1",
        {"actor": actor, "ids": _json(ids)})}


def _shared_topics(db, actor, ids):
    # First bound the author's index walk, then probe the reader's public
    # writing in only the readable topics reached by that walk.
    return db.execute(
        "WITH places AS MATERIALIZED (SELECT m.topic_id AS id,max(m.seq) AS latest "
        "FROM json_each(:ids) wanted CROSS JOIN messages m ON m.id=wanted.value WHERE " + VISIBLE +
        " AND NOT EXISTS (SELECT 1 FROM message_removals gone WHERE gone.message_id=m.id) GROUP BY m.topic_id) "
        "SELECT t.id,t.workspace_id,t.creator_id,substr(CAST(t.title AS BLOB),1,1025) AS title,"
        " substr(CAST(w.title AS BLOB),1,1025) AS workspace_title "
        "FROM places CROSS JOIN topics t ON t.id=places.id CROSS JOIN workspaces w ON w.id=t.workspace_id "
        "WHERE t.workspace_id<>:people AND t.replaced_by IS NULL AND " + READABLE +
        " AND EXISTS (SELECT 1 FROM messages own INDEXED BY public_actor_writing WHERE own.topic_id=t.id "
        "AND own.author_id=:actor AND own.private_to IS NULL "
        "AND NOT EXISTS (SELECT 1 FROM message_removals gone WHERE gone.message_id=own.id)) "
        "ORDER BY places.latest DESC", {"actor": actor, "ids": _json(ids), "people": PEOPLE_WORKSPACE}).fetchall()


def _shared_wikis(db, actor, topic_ids):
    from .knowledge import RECALL_READABLE

    # Topic participation alone does not grant access to the outcome's Wikis.
    scope = (" FROM json_each(:topics) wanted CROSS JOIN knowledge_wikis wiki INDEXED BY knowledge_wiki_topic "
             "ON wiki.topic_id=wanted.value CROSS JOIN workspaces w ON w.id=wiki.workspace_id "
             "WHERE wiki.state='current' AND " + RECALL_READABLE)
    params = {"actor": actor, "topics": _json(topic_ids), "limit": PERSON_ROWS}
    total = db.execute("SELECT count(*)" + scope, params).fetchone()[0]
    rows = db.execute("SELECT wiki.id,wiki.topic_id,wiki.workspace_id,"
                      " substr(CAST(wiki.name AS BLOB),1,1025) AS name" + scope
                      + " ORDER BY wiki.topic_id,wiki.id LIMIT :limit", params)
    return total, [dict(row, name=_prefix(row["name"])[0]) for row in rows]


def _pack_shared(answer, groups):
    # Count the rendered bytes once per item. Counts describe visible rows
    # before either the per-list cap or the overall byte cap.
    room = LIMITS["summary_utf8_bytes"] - len(_json(answer).encode("utf-8"))
    for index, entries in enumerate(zip_longest(*(rows[:PERSON_ROWS] for rows in groups.values()))):
        for key, row in zip(groups, entries):
            if row is None or len(answer[key]) != index:
                continue
            size = len(_json(plain(row)).encode("utf-8")) + bool(answer[key])
            if size > room:
                continue
            answer[key].append(row)
            room -= size
    return answer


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
            pending = _pending_by_author(db, actor, ids, self._actor_kind(db, actor) == "human")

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

    def _person_waits(self, db, actor, person, part, cursor):
        waiting_on_me = part == "waiting_on_me"
        recipient, author = (actor, person) if waiting_on_me else (person, actor)
        # The other person's reminders are private. Read their outstanding
        # Asks as if all were awake, then apply the actual reader's access.
        snoozed = None if waiting_on_me else {}
        waiting = list(self._waiting_dossiers(
            db, recipient, ask_authors=(author,), public_only=True, snoozed=snoozed,
            include_snoozed=not waiting_on_me))
        places = {row["topic_id"] for row, _, _ in waiting}
        if not waiting_on_me:
            places = {row[0] for row in db.execute(
                "SELECT t.id FROM json_each(:topics) wanted CROSS JOIN topics t ON t.id=wanted.value "
                "CROSS JOIN workspaces w ON w.id=t.workspace_id WHERE " + READABLE,
                {"actor": actor, "topics": _json(sorted(places))})}
        # Count the indexed open Ask sources without projecting their titles
        # or words until they fall inside this page.
        sources = {message: source["seq"] for row, authors, _ in waiting if row["topic_id"] in places
                   for message, (source, _, _) in authors.get(author, {}).items()}
        ids = sorted((message for message, seq in sources.items() if cursor is None or seq < cursor),
                     key=sources.__getitem__, reverse=True)[:PERSON_ROWS + 1]
        return _person_messages(db, actor, ids), len(sources)

    def _view_person(self, db, actor, args):
        from .stacks import StackRoots

        person = _person_id(db, actor, args)
        part, cursor = args.get("part"), args.get("cursor")
        if part not in (*WAITING_PARTS, "activity", "tells"):
            raise Refusal("INVALID_ARGUMENT", "Choose a part of this person's page")
        if "cursor" in args and (type(cursor) is not int or not 1 <= cursor <= 9223372036854775807):
            raise Refusal("INVALID_ARGUMENT", "Use the previous person page's cursor")
        answer = {"instance_id": self.instance_id, "person_id": person, "part": part}
        waiting = part in WAITING_PARTS
        continuation = None
        if waiting:
            rows, answer["total"] = self._person_waits(db, actor, person, part, cursor)
        else:
            window = _author_window(db, person, AUTHOR_PAGE, cursor)
            rows = _person_messages(db, actor, [row["id"] for row in window], part=part)
            if len(window) == AUTHOR_PAGE:
                # Progress across a fully filtered window and never start the
                # next scan above its known boundary once all visible rows fit.
                continuation = window[-1]["seq"]

        visible = rows[:PERSON_ROWS]
        ids = [row["id"] for row in visible]
        roots = StackRoots(db, actor)
        roots.prefetch(ids)
        root_of = {id_: roots.root(id_) for id_ in ids}
        previews = _person_previews(db, actor, sorted(set(ids) | set(root_of.values())))
        recipients = {row["id"]: json.loads(row["addressees"]) for row in visible}
        names = _visible_names(db, {person} | {who for people in recipients.values() for who in people})
        other_ids = [row["id"] for row in visible if row["author_id"] != actor]
        unread = _person_unread(db, actor, other_ids, self._actor_kind(db, actor) == "human")

        def item(row):
            id_, root = row["id"], root_of[row["id"]]
            source = previews[id_]
            excerpt = _prefix(opening(source["body"], first_line=True)[0].encode("utf-8"))[0]
            addressed = recipients[id_]
            dm = row["workspace_id"] == PEOPLE_WORKSPACE
            place = _person_place(row, topic_title=names[person] if dm else None)
            result = {
                "seq": row["seq"], "message_id": id_, "author_id": row["author_id"], "sent_ms": row["sent_ms"],
                "dossier_id": root, "dossier_title": _person_dossier_title(root, previews), **place,
                "excerpt": mark(id_, source["revision"], excerpt), "read": id_ not in unread, "is_dm": dm,
                "audience": "reader" if actor in addressed else "others" if addressed else "everyone",
                "addressees": [{"id": who, "name": names[who]} for who in addressed if who in names],
                "go_ahead": bool(row["go_ahead"]),
            }
            if waiting:
                question = self._read_question(db, actor, id_)
                if question and "snoozed" in question:
                    own_timers = [timer for timer in question.pop("snoozed") if timer["actor_id"] == actor]
                    if own_timers:
                        question["snoozed"] = own_timers
                if question and question.get("can_close_no_response"):
                    result["revision"] = source["revision"]
                result["question"] = question
            return result

        def append_scan_boundary(page):
            if page["next_cursor"] is None:
                page["next_cursor"] = continuation
            return page

        return _bounded_page(answer, rows, PERSON_ROWS, item, "seq",
                             pack=append_scan_boundary if continuation is not None else None)

    def _view_person_shared(self, db, actor, args):
        from .rail_counts import RailCounts

        person = _person_id(db, actor, args)
        author_window = _author_window(db, person, SHARED_TOPIC_WINDOW)
        author_ids = [row["id"] for row in author_window if not withheld(row["id"])]
        topics = _shared_topics(db, actor, author_ids)
        topic_ids = [row["id"] for row in topics]
        outcomes = {row["workspace_id"]: {"id": row["workspace_id"], "title": _prefix(row["workspace_title"])[0]}
                    for row in topics}
        counts = RailCounts(self, db, actor, topics=topic_ids[:PERSON_ROWS]) if topics else None
        names = _visible_names(db, {row["creator_id"] for row in topics[:PERSON_ROWS]})
        wiki_count, wikis = _shared_wikis(db, actor, topic_ids)
        dossiers, dossier_count = self._person_dossiers(db, actor, author_window[:AUTHOR_PAGE])

        def topic_item(row):
            keeper = row["creator_id"]
            return {"id": row["id"], "title": _prefix(row["title"])[0], "workspace_id": row["workspace_id"],
                    "workspace_title": _prefix(row["workspace_title"])[0],
                    "keeper": {"id": keeper, "name": names[keeper]} if keeper in names else None,
                    **counts.topic(row["id"])}

        groups = {"topics": [topic_item(row) for row in topics[:PERSON_ROWS]],
                  "outcomes": list(outcomes.values()), "wikis": wikis, "dossiers": dossiers}
        totals = {"topics": len(topics), "outcomes": len(outcomes), "wikis": wiki_count, "dossiers": dossier_count}
        return _pack_shared({"instance_id": self.instance_id, "person_id": person, "totals": totals,
                             **{key: [] for key in groups}}, groups)

    def _person_dossiers(self, db, actor, theirs):
        from .stacks import StackRoots

        ours = _author_window(db, actor, AUTHOR_PAGE)
        they_wrote = _person_messages(db, actor, [row["id"] for row in theirs], part="activity")
        we_wrote = _person_messages(db, actor, [row["id"] for row in ours], part="activity")
        roots = StackRoots(db, actor)
        roots.prefetch([row["id"] for row in they_wrote + we_wrote])

        def latest_by_root(rows):
            latest = {}
            for row in rows:
                latest.setdefault(roots.root(row["id"]), row)
            return latest

        mine, other = latest_by_root(we_wrote), latest_by_root(they_wrote)
        together = {root: max((mine[root], other[root]), key=lambda row: row["seq"])
                    for root in mine.keys() & other.keys() if not withheld(root)}
        shown = sorted(together, key=lambda root: together[root]["seq"], reverse=True)[:PERSON_ROWS]
        previews = _person_previews(db, actor, shown)
        return [{"id": root, "title": _person_dossier_title(root, previews), **_person_place(together[root]),
                 "sent_ms": together[root]["sent_ms"]} for root in shown], len(together)
