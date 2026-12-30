from __future__ import annotations

"""Personal dossier positions (731). Reads never create records. See docs/dossier-order.md."""

import json

from .contract import Refusal
from .whispers import VISIBLE

ORDER_SCHEMA = [
    "CREATE TABLE dossier_order (actor_id TEXT NOT NULL REFERENCES actors(id), topic_id TEXT NOT NULL REFERENCES topics(id), "
    "root_id TEXT NOT NULL REFERENCES messages(id), key REAL NOT NULL, entry_key REAL NOT NULL, tie INTEGER NOT NULL, "
    "PRIMARY KEY(actor_id,topic_id,root_id))",
    "CREATE INDEX dossier_order_keys ON dossier_order(actor_id,topic_id,key)",
]
ORDER_DOWN = ("DROP TABLE dossier_order",)
ORDER_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM dossier_order)"

STEADY_ORDER = "steady_dossier_order"
_STEADY_KEY = STEADY_ORDER + ":"


def dossier_rail_view(db, actor):
    row = db.execute("SELECT value FROM metadata WHERE key=?", ("dossier-rail-view:" + actor,)).fetchone()
    return json.loads(row[0]) if row else {"view": "automatic", "revision": 0}


def steady_order(db, actor):
    row = db.execute("SELECT json_extract(value,'$.enabled'),json_extract(value,'$.revision') "
                     "FROM metadata WHERE key=?", (_STEADY_KEY + actor,)).fetchone()
    return {"enabled": bool(row[0]), "revision": row[1]} if row else {"enabled": False, "revision": 0}


def place_floor(db, actor):
    row = db.execute("SELECT json_extract(value,'$.place_floor') FROM metadata WHERE key=?",
                     (_STEADY_KEY + actor,)).fetchone()
    return row[0] if row else 0


def set_steady_order(db, actor, enabled, revision):
    if enabled:
        # Clear pre-switch places without rewriting or unfencing their historical acts.
        floor = db.execute("SELECT coalesce(max(id),0) FROM message_acts").fetchone()[0]
        # Without a saved rank, each canonical root uses its opening sequence.
        db.execute("DELETE FROM dossier_order WHERE actor_id=?", (actor,))
    else:
        floor = place_floor(db, actor)
    db.execute("INSERT INTO metadata VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (_STEADY_KEY + actor, json.dumps({"enabled": enabled, "revision": revision, "place_floor": floor})))


def stored_rank(db, actor, topic, root):
    row = db.execute("SELECT key,entry_key,tie FROM dossier_order WHERE actor_id=? AND topic_id=? AND root_id=?",
                     (actor, topic, root)).fetchone()
    return dict(row) if row is not None else None


def rank(db, actor, topic, root):
    row = stored_rank(db, actor, topic, root)
    if row is not None:
        return row
    # A reader newly admitted to old history has no old ordering to preserve.
    seq = db.execute("SELECT seq FROM messages WHERE id=?", (root,)).fetchone()[0]
    return {"key": seq, "entry_key": seq, "tie": seq}


def ranks(db, actor, topic, roots):
    """The same stored order or original sequence as rank(), for one reader's visible roots."""
    return {row["id"]: row for row in db.execute(
        "SELECT m.id,m.seq AS root_seq,coalesce(o.key,m.seq) AS key,coalesce(o.entry_key,m.seq) AS entry_key,coalesce(o.tie,m.seq) AS tie "
        "FROM json_each(?) r CROSS JOIN messages m ON m.id=r.value "
        "LEFT JOIN dossier_order o ON o.actor_id=? AND o.topic_id=? AND o.root_id=m.id",
        (json.dumps(list(roots)), actor, topic))}


def put(db, actor, topic, root, key, tie, entry=False):
    entry_key = key if entry else rank(db, actor, topic, root)['entry_key']
    _save_rank(db, actor, topic, root, key, entry_key, tie)


def _save_rank(db, actor, topic, root, key, entry_key, tie):
    db.execute("INSERT INTO dossier_order VALUES (?,?,?,?,?,?) ON CONFLICT(actor_id,topic_id,root_id) "
               "DO UPDATE SET key=excluded.key,entry_key=excluded.entry_key,tie=excluded.tie",
               (actor, topic, root, key, entry_key, tie))


def restore_rank(db, actor, topic, root, previous):
    if previous is None:
        db.execute("DELETE FROM dossier_order WHERE actor_id=? AND topic_id=? AND root_id=?", (actor, topic, root))
    else:
        _save_rank(db, actor, topic, root, previous["key"], previous["entry_key"], previous["tie"])


def edge(db, actor, topic, top):
    # Includes dormant source roots: they can only widen the range, never move a live dossier.
    row = db.execute("SELECT key FROM dossier_order WHERE actor_id=? AND topic_id=? ORDER BY key " +
                     ("DESC" if top else "ASC") + " LIMIT 1", (actor, topic)).fetchone()
    if top:
        seq = db.execute("SELECT coalesce(max(seq),0) FROM messages WHERE topic_id=?", (topic,)).fetchone()[0]
        return max(row[0] if row else 0, seq) + 1
    return min(row[0] if row else 0, 0) - 1



def returning(db, actor, topic, root, key=None):
    old = rank(db, actor, topic, root)
    put(db, actor, topic, root, edge(db, actor, topic, False) if key is None else key, old['tie'], entry=True)


def raise_to_top(db, actor, topic, root, seq):
    put(db, actor, topic, root, edge(db, actor, topic, True), seq, entry=True)


def published_root(db, readers, topic_id, message_id, seq):
    """Position a freshly inserted root, whose sequence is the newest in its topic."""
    db.execute(
        """WITH positions AS MATERIALIZED (
            SELECT reader.value AS actor_id, 1 + max(:seq, coalesce((
                SELECT key FROM dossier_order WHERE actor_id=reader.value AND topic_id=:topic
                ORDER BY key DESC LIMIT 1
            ), 0)) AS key
            FROM json_each(:readers) reader
        )
        INSERT INTO dossier_order (actor_id,topic_id,root_id,key,entry_key,tie)
        SELECT actor_id,:topic,:root,key,key,:seq FROM positions""",
        {"topic": topic_id, "root": message_id, "seq": seq, "readers": json.dumps(sorted(readers))},
    )


def _has_prior_return(db, actor, topic, root, through, seq, roots):
    # The saved tie normally points to the reply that returned this dossier.
    # Prove it still counts after joins, splits, removal or a placement change.
    from .stacks import ARCHIVE_RETURN, MEMBERS
    keys = {"actor": actor, "topic": topic, "root": root, "through": through, "seq": seq}
    row = db.execute(
        "SELECT m.id FROM dossier_order o JOIN messages m ON m.seq=o.tie "
        "WHERE o.actor_id=:actor AND o.topic_id=:topic AND o.root_id=:root "
        "AND m.topic_id=:topic AND m.seq<:seq AND " + VISIBLE + " AND " + ARCHIVE_RETURN,
        keys).fetchone()
    try:
        if row is not None and roots.root(row["id"]) == root:
            return True
        # When the archive is recent, avoid walking its entire history.
        # Apply the limit to raw topic rows so even hidden traffic is bounded.
        limit = 64
        recent = db.execute(
            "SELECT CASE WHEN " + ARCHIVE_RETURN + " AND " + VISIBLE + " THEN m.id END "
            "FROM messages m INDEXED BY topic_messages "
            "WHERE m.topic_id=:topic AND m.seq>:through AND m.seq<:seq ORDER BY m.seq DESC LIMIT :limit",
            dict(keys, limit=limit)).fetchall()
        candidates = [row[0] for row in recent if row[0] is not None]
        roots.prefetch(candidates)
        if any(roots.root(mid) == root for mid in candidates):
            return True
        if len(recent) < limit:
            return False
    except Refusal as error:
        if error.code != "STACK_CHANGED":
            raise
        # A rank or recent reply can point into an unrelated, irregular dossier.
    # A reset or split can leave no usable rank witness. Seek only members of
    # this dossier and stop as soon as a qualifying earlier reply is found.
    return db.execute(
        MEMBERS + " SELECT 1 FROM members p CROSS JOIN messages m ON m.id=p.id "
        "WHERE m.seq<:seq AND " + ARCHIVE_RETURN + " LIMIT 1", keys).fetchone() is not None


def published(db, readers, message, recipients):
    """Position this publication and return the people whose deliveries stay quiet in Archive."""
    from .stacks import StackRoots, MEMBERS
    quiet = set()
    topic, seq = message['topic_id'], message['seq']
    addressees, answers = message['addressees'], message['answers']
    for actor in readers:
        roots = StackRoots(db, actor)
        root = roots.root(message['id'])
        if root == message['id']:
            raise_to_top(db, actor, topic, root, seq)
            continue
        if message['author_id'] == actor:
            continue
        trashed, steady = db.execute(
            "SELECT (SELECT json_extract(value,'$.trashed') FROM message_acts "
            "WHERE message_id=? AND kind='trash' AND owner=? ORDER BY revision DESC LIMIT 1),"
            " (SELECT json_extract(value,'$.enabled') FROM metadata WHERE key=?)",
            (root, actor, _STEADY_KEY + actor)).fetchone()
        if not trashed:
            directed = actor in addressees or actor == answers
            if steady and directed:
                prior = db.execute(
                    "SELECT json_extract(value,'$.through') FROM message_acts "
                    "WHERE message_id=? AND kind='aside' AND owner=? ORDER BY revision DESC LIMIT 1",
                    (root, actor)).fetchone()
                if prior is None or prior[0] is None or seq <= prior[0]:
                    continue
                if not _has_prior_return(db, actor, topic, root, prior[0], seq, roots):
                    raise_to_top(db, actor, topic, root, seq)
                continue
            if not directed:
                # Steady order never moves for a general reply. Only an
                # actual broadcast delivery can still need settling here.
                if steady and (addressees or actor not in recipients):
                    continue
                below = db.execute(
                    "SELECT (SELECT json_extract(value,'$.through') FROM message_acts "
                    "WHERE message_id=? AND kind='aside' AND owner=? ORDER BY revision DESC LIMIT 1) "
                    "FROM actors WHERE id=? AND kind='human'", (root, actor, actor)).fetchone()
                if below and below[0] is not None:
                    if addressees:  # Between others, already settled by the caller.
                        continue
                    # A saved aside survives a return. Only suppress New
                    # while the canonical dossier is still hidden.
                    if not _has_prior_return(db, actor, topic, root, below[0], seq, roots):
                        if actor in recipients:
                            quiet.add(actor)
                        continue
                if steady:
                    continue
            raise_to_top(db, actor, topic, root, seq)
            continue
        # Trash keeps its previous archival and Undo semantics.
        aside = db.execute(
            "SELECT json_extract(value,'$.through') FROM message_acts "
            "WHERE message_id=? AND kind='aside' AND owner=? ORDER BY revision DESC LIMIT 1",
            (root, actor)).fetchone()
        if aside and aside[0] is not None and seq > aside[0]:
            earlier = db.execute(
                MEMBERS + " SELECT 1 FROM members p JOIN messages m ON m.id=p.id "
                "WHERE m.author_id<>:actor AND :through<m.seq AND m.seq<:seq LIMIT 1",
                {"root": root, "actor": actor, "through": aside[0], "seq": seq}).fetchone()
            if not earlier:
                returning(db, actor, topic, root)
    return quiet


def placed(db, actor, message, value):
    from .stacks import StackRoots, current_acts, EMPTY, _reader_places
    topic = message['topic_id']
    roots = StackRoots(db, actor)
    root = roots.root(message['id'])
    context = {}
    acts = current_acts(db, actor, [root], source_items=False, context=context).get(root, EMPTY)
    key = acts['placed']
    if key is None:
        key = next((row['placed'] for row in _reader_places(db, actor, topic, after=context.get("place_floor"))
                    if roots.root(row['message_id']) == root), None)
    old = rank(db, actor, topic, root)
    put(db, actor, topic, root, old['entry_key'] if key is None else key, old['tie'])


# The 48→49 migration must not acquire later projection/schema dependencies.
# These are its original whisper, ancestry and latest-act rules, not the
# current foreground interpretation of a removed or withdrawn message.
_VISIBLE_48 = "(m.private_to IS NULL OR m.author_id=:actor OR m.private_to=:actor)"


def _order_act_48(db, message, kind, owner, field):
    row = db.execute("SELECT json_extract(value,?) FROM message_acts WHERE message_id=? AND kind=? AND owner=? "
                     "ORDER BY revision DESC LIMIT 1", ("$." + field, message, kind, owner)).fetchone()
    return row[0] if row else None


class _OrderRoots48:
    def __init__(self, db, actor):
        self.db, self.actor, self.roots = db, actor, {}

    def root(self, message):
        path, seen, at = [], set(), message
        for _ in range(10000):  # Version48's JOIN_DEPTH.
            if at in self.roots:
                at = self.roots[at]
                break
            if at in seen:
                raise Refusal("STACK_CHANGED", "This dossier has a cyclic join; read it again")
            path.append(at)
            seen.add(at)
            row = self.db.execute("SELECT topic_id,reply_to FROM messages WHERE id=?", (at,)).fetchone()
            parent = _order_act_48(self.db, at, "join", "", "into") or row["reply_to"]
            if not parent:
                break
            above = self.db.execute("SELECT topic_id,author_id,private_to FROM messages WHERE id=?", (parent,)).fetchone()
            if (not above or above["topic_id"] != row["topic_id"]
                    or above["private_to"] is not None and self.actor not in (above["author_id"], above["private_to"])):
                break
            at = parent
        else:
            raise Refusal("STACK_CHANGED", "This dossier's ancestry is too deep")
        for member in path:
            self.roots[member] = at
        return at


def freeze(db):
    """Explicit migration only: preserve each existing reader's effective old order, including legacy places.

    The operator migration visits topics individually. Foreground reads/publications never reconstruct history.
    """
    for (topic,) in db.execute("SELECT id FROM topics").fetchall():
        readers = db.execute("SELECT owner_id FROM workspaces WHERE id=(SELECT workspace_id FROM topics WHERE id=?1) "
                             "UNION SELECT creator_id FROM topics WHERE id=?1 "
                             "UNION SELECT actor_id FROM workspace_members WHERE workspace_id=(SELECT workspace_id FROM topics WHERE id=?1) "
                             "UNION SELECT actor_id FROM topic_participants WHERE topic_id=?1 "
                             "UNION SELECT author_id FROM messages WHERE topic_id=?1 "
                             "UNION SELECT d.recipient_id FROM messages m JOIN deliveries d ON d.message_id=m.id WHERE m.topic_id=?1", (topic,)).fetchall()
        for (actor,) in readers:
            roots, groups = _OrderRoots48(db, actor), {}
            for item in db.execute("SELECT m.id,m.seq,m.author_id FROM messages m WHERE m.topic_id=:topic AND " + _VISIBLE_48,
                                   {'topic': topic, 'actor': actor}):
                root = roots.root(item['id'])
                if item['id'] == root or item['author_id'] != actor or _order_act_48(db, item['id'], 'join', '', 'into'):
                    groups[root] = max(groups.get(root, 0), item['seq'])
                else:
                    groups.setdefault(root, db.execute("SELECT seq FROM messages WHERE id=?", (root,)).fetchone()[0])
            legacy = {}
            for row in db.execute("SELECT a.message_id,json_extract(a.value,'$.key') AS placed FROM message_acts a INDEXED BY topic_acts "
                                  "JOIN messages m ON m.id=a.message_id WHERE a.topic_id=:topic AND a.kind='place' AND a.owner=:actor AND " + _VISIBLE_48 +
                                  " AND a.revision=(SELECT max(b.revision) FROM message_acts b WHERE b.message_id=a.message_id AND b.kind='place' AND b.owner=:actor)"
                                  " AND json_extract(a.value,'$.key') IS NOT NULL ORDER BY a.at_ms DESC,a.id DESC", {'topic': topic, 'actor': actor}):
                legacy.setdefault(roots.root(row['message_id']), row['placed'])
            for root, lifted in groups.items():
                placed = _order_act_48(db, root, 'place', actor, 'key')
                key = placed if placed is not None else legacy.get(root, lifted)
                put(db, actor, topic, root, key, lifted, entry=True)
