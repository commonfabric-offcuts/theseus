from __future__ import annotations

"""What people record about messages as they read a topic in reply stacks (docs/reply-stacks.md).

A message never changes. Each act about one is a new row here, with who did it
and when, so nothing is overwritten and anyone can see and take back a shared
change:

- `star` (message.star): the reader keeps the message for themselves. Theirs
  alone; it holds on every device and never folds.
- `deal` (message.deal): the reader dealt with the stack as far as this message
  (by replying in it or a thumbs-up), so it folds to its newest reply the next
  time they come to it. Theirs alone.
- `fold` (message.fold): the reader folded this message to one line, on every
  device and after reloads, until they unfold it. Theirs alone. message.fold_through
  writes the same rows for a message and every message before it in its dossier at
  once, loaded on the reader's page or not (item 472).
- `place` (stack.place): where the reader keeps the stack this message heads in
  their own order of the topic's stacks, as a number to sort by, or none to let
  new replies move it again. Theirs alone. The page places a dossier on its first
  message, which its position carries to every message in it (item 550).
- `level` (stack.level): personal fold and view overrides on the canonical
  first message. Omit a field to keep it or clear it with null. A cleared
  view uses the reader's topic default at the root's opening sequence.
- `name` (stack.name): the short name of the dossier this message is the first
  message of; a name typed anywhere in a dossier lands there. The topic's:
  anyone who reads it may rename it, everyone sees it, and it says who typed
  it. Empty gives the stack back its first line. A minted name (item 479,
  `minted: true`) is an agent's two to five words for a dossier nobody has
  named, once a reply on the record has landed in it: only its namer
  (dossier_namer) may mint it, and only while no name was ever given.
- `join` (stack.join): the stack this message heads is joined to the end of
  another stack (`into`, a message of that stack), or split back out (none).
  The topic's, wiki style, with who did it.
- `cover` (stack.cover, covers.py): the dossier's cover on its first message:
  where it stands, what waits on the outcome's owner, and its payload. Done
  follows acceptance or a verified shipment for a preview (items 624 and 704). The topic's.
- `aside` (stack.aside): the reader moved the dossier this message is the first
  message of below More, as far as a message (`through`), or brought it back
  (none). Theirs alone. A topic keeps starred archives in the Dock.

A personal row belongs to its reader (`owner` is their id); a shared row has the
empty owner. An act's revision counts its rows for that message, kind and owner,
so the newest row is the act as it stands, and every act is fenced on the
revision its sender read: a late request never undoes a newer one.

Who hears of it: a personal act only its reader, a shared act everyone who reads
the message (Reactions._message_readers), each through an actor-scoped change
`acts` keyed by the topic, at the act's row id, which only grows. Nothing is
written to a topic's or outcome's scope, so no count, light, activity time or
"new" moves.
"""

import json
import math
import re

from .contract import LIMITS, READABLE, Refusal, _bounded_page, _identifier, _json, _page_size
from .operation_records import NOT_RUN_NOTICE
from .delivery import _now_ms
from .dossier_attachment_titles import AttachmentTitles, wordless_sql
from .whispers import VISIBLE, visible
from .message_edit import current_words, words, words_at, withheld
from .withdrawal import OWN_WITHDRAWN_ASK, dossier_excerpt_sql
from .topic_reading import message_key, sent_to_person, unread_delivery, unread_groups
from .marks import MARKED_BY_MESSAGE
from . import cover_values, dossier_defaults, dossier_order, media_removal


def _act_table(kinds):
    return ("CREATE TABLE message_acts (id INTEGER PRIMARY KEY AUTOINCREMENT, "
            "kind TEXT NOT NULL CHECK(kind IN (%s)), "
            "message_id TEXT NOT NULL REFERENCES messages(id), topic_id TEXT NOT NULL REFERENCES topics(id), seq INTEGER NOT NULL, "
            "owner TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES actors(id), value TEXT NOT NULL, at_ms INTEGER NOT NULL, "
            "revision INTEGER NOT NULL CHECK(revision>0), UNIQUE(message_id,kind,owner,revision))" % ",".join("'%s'" % kind for kind in kinds))


# SQL for an aside that can appear on the Archived shelf. The caller still
# selects the reader's latest act and checks whether a newer reply returned it.
ARCHIVED_ASIDE = "json_extract(a.value,'$.through') IS NOT NULL AND json_type(a.value,'$.keep') IS NOT 'true' AND json_extract(a.value,'$.until_ms') IS NULL"


ACT_INDEXES = ["CREATE INDEX topic_acts ON message_acts(topic_id,seq)", "CREATE INDEX reader_stars ON message_acts(owner,kind,id)"]
# Version 35's table, which the stacks' step makes; version 37 adds the fold.
ACT_SCHEMA = [_act_table(("star", "deal", "place", "name", "join"))] + ACT_INDEXES
FOLD_SCHEMA = [_act_table(("star", "deal", "fold", "place", "name", "join"))] + ACT_INDEXES
ASIDE_INDEXES = ["CREATE INDEX stack_replies ON messages(reply_to,topic_id)",
                 "CREATE INDEX stack_joins ON message_acts(json_extract(value,'$.into')) WHERE kind='join'"]
ACT_FRESH = [_act_table(("star", "deal", "fold", "place", "name", "join", "aside"))] + ACT_INDEXES + ASIDE_INDEXES
# Version 46 lets the table hold a dossier's cover (item 624), and finds the covers whose payload a message delivered,
# so the owner's 👍 or word on it settles Done at once.
COVER_INDEXES = ["CREATE INDEX cover_payloads ON message_acts(json_extract(value,'$.payload.message_id')) WHERE kind='cover'"]
ACT_COVERS = [_act_table(("star", "deal", "fold", "place", "name", "join", "aside", "cover"))] + ACT_INDEXES + ASIDE_INDEXES + COVER_INDEXES
ACT_DOWN = ("DROP INDEX reader_stars", "DROP INDEX topic_acts", "DROP TABLE message_acts")
# Any row: dropping one would restart its revisions, and a late request could then undo a newer act.
ACT_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM message_acts)"


def _rebuilt(table):
    """The statements that build message_acts again as table, keeping every row, its id, and where
    the next id goes on from (sqlite_sequence), which a dropped table would lose: a change to the
    acts is announced at its row id, which only grows."""
    columns = "id,kind,message_id,topic_id,seq,owner,actor_id,value,at_ms,revision"
    return ["CREATE TABLE message_acts_kept AS SELECT %s FROM message_acts" % columns,
            "CREATE TABLE message_acts_sequence AS SELECT seq FROM sqlite_sequence WHERE name='message_acts'",
            "DROP TABLE message_acts", table,
            "INSERT INTO message_acts(%s) SELECT %s FROM message_acts_kept ORDER BY id" % (columns, columns),
            "DELETE FROM sqlite_sequence WHERE name='message_acts'",
            "INSERT INTO sqlite_sequence(name,seq) SELECT 'message_acts',seq FROM message_acts_sequence",
            "DROP TABLE message_acts_sequence", "DROP TABLE message_acts_kept"] + ACT_INDEXES


# Version 37 lets the table hold a fold. SQLite changes a CHECK only by building the table again.
FOLD_UP = _rebuilt(FOLD_SCHEMA[0])
FOLD_DOWN = _rebuilt(ACT_SCHEMA[0])
# Any fold, even one taken back: version 36 cannot hold its rows, and dropping them would restart its revisions.
FOLD_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM message_acts WHERE kind='fold')"

ASIDE_UP = _rebuilt(ACT_FRESH[0]) + ASIDE_INDEXES
ASIDE_DOWN = ["DROP INDEX stack_replies"] + _rebuilt(FOLD_SCHEMA[0])
ASIDE_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM message_acts WHERE kind='aside')"

# Building the table again drops its own indexes: _rebuilt puts back the acts' two, and each step the joins' (the
# stack_replies index is on messages, which stays).
COVER_UP = _rebuilt(ACT_COVERS[0]) + ASIDE_INDEXES[1:] + COVER_INDEXES
COVER_DOWN = _rebuilt(ACT_FRESH[0]) + ASIDE_INDEXES[1:]
# Any cover, even one cleared since: version 45 cannot hold its rows, and dropping them would restart its revisions.
COVER_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM message_acts WHERE kind='cover')"

# Pipeline 738: refresh is its own act; existing cover values/revisions stay exact.
ACT_REFRESH = [_act_table(("star", "deal", "fold", "place", "name", "join", "aside", "cover", "cover_refresh"))] + ACT_INDEXES + ASIDE_INDEXES + COVER_INDEXES
REFRESH_UP = _rebuilt(ACT_REFRESH[0]) + ASIDE_INDEXES[1:] + COVER_INDEXES
REFRESH_DOWN = _rebuilt(ACT_COVERS[0]) + ASIDE_INDEXES[1:]
REFRESH_DOWN += COVER_INDEXES


# 786 uses the same durable refresh act shape for an ordinary message target.
ACT_MESSAGE_REFRESH = [_act_table(("star", "deal", "fold", "place", "name", "join", "aside", "cover", "cover_refresh", "message_refresh"))] + ACT_INDEXES + ASIDE_INDEXES + COVER_INDEXES
MESSAGE_REFRESH_UP = _rebuilt(ACT_MESSAGE_REFRESH[0]) + ASIDE_INDEXES[1:] + COVER_INDEXES
MESSAGE_REFRESH_DOWN = _rebuilt(ACT_REFRESH[0]) + ASIDE_INDEXES[1:] + COVER_INDEXES
MESSAGE_REFRESH_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM message_acts WHERE kind='message_refresh')"

# 858 keeps a reader's explicit dossier presentation on its canonical first message.
ACT_LEVEL = [_act_table(("star", "deal", "fold", "place", "name", "join", "aside", "cover", "cover_refresh", "message_refresh", "level"))] + ACT_INDEXES + ASIDE_INDEXES + COVER_INDEXES
LEVEL_UP = _rebuilt(ACT_LEVEL[0]) + ASIDE_INDEXES[1:] + COVER_INDEXES
LEVEL_DOWN = _rebuilt(ACT_MESSAGE_REFRESH[0]) + ASIDE_INDEXES[1:] + COVER_INDEXES
# A cleared preference still has history and revisions; rollback must retain it.
LEVEL_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM message_acts WHERE kind='level')"

TRASH_INDEX = ("CREATE INDEX reader_trash_recent ON message_acts(owner,topic_id,id DESC) "
               "WHERE kind='trash' AND json_extract(value,'$.trashed')=1")
ACT_TRASH = [_act_table(("star", "deal", "fold", "place", "name", "join", "aside", "cover", "cover_refresh",
                         "message_refresh", "level", "trash"))] + ACT_INDEXES + ASIDE_INDEXES + COVER_INDEXES + [TRASH_INDEX]
TRASH_SCHEMA = _rebuilt(ACT_TRASH[0]) + ASIDE_INDEXES[1:] + COVER_INDEXES + [TRASH_INDEX]
TRASH_DOWN = _rebuilt(ACT_LEVEL[0]) + ASIDE_INDEXES[1:] + COVER_INDEXES
TRASH_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM message_acts WHERE kind='trash')"

PERSONAL = {"star", "deal", "fold", "place", "aside", "level", "trash"}
# The command for each act, and the revision its sender read.
KINDS = {"message.star": ("star", "star_revision"), "message.deal": ("deal", "deal_revision"),
         "message.fold": ("fold", "fold_revision"), "stack.place": ("place", "place_revision"), "stack.name": ("name", "name_revision"),
         "stack.join": ("join", "join_revision"), "stack.aside": ("aside", "aside_revision"), "stack.level": ("level", "level_revision"),
         "stack.trash": ("trash", "trash_revision")}
# A short name is one line of at most this many characters; the page ends a long one in "…".
NAME_CHARS = 200
# A place is a number to sort by; this bound keeps it exact as JSON in every client.
PLACE_BOUND = 1e15
# The longest chain of joins and replies a join is checked through for a loop.
JOIN_DEPTH = 10000
# A minted name is this many words, from the fewest to the most (item 479).
MINT_WORDS = (2, 5)

NONE = {"aside": {"through": None}, "star": {"starred": False}, "deal": {"dealt": False}, "fold": {"folded": False}, "place": {"key": None}, "name": {"name": ""}, "join": {"into": None},
        "cover": cover_values.EMPTY_COVER, "level": {"level": None, "view": None}, "trash": {"trashed": False}}
EMPTY = {"aside": None, "aside_revision": 0, "starred": False, "star_revision": 0, "dealt": False, "deal_revision": 0, "folded": False, "fold_revision": 0,
         "placed": None, "place_revision": 0, "level": None, "view": None, "level_revision": 0,
         "name": None, "name_revision": 0, "joined": None, "join_revision": 0, "cover": None, "cover_revision": 0, "cover_refresh": None, "cover_refresh_revision": 0, "message_refresh": None, "message_refresh_revision": 0}


def _flag(args, name, words):
    if set(args) != {name} or not isinstance(args[name], bool):
        raise Refusal("INVALID_ARGUMENT", words)
    return {name: args[name]}


def _value(kind, args):
    """The act's stored value, from its command's args, or a refusal saying what it takes."""
    if kind == "level":
        if not args or set(args) - {"level", "view"} or args.get("level") not in (None, "folded", "open"):
            raise Refusal("INVALID_ARGUMENT", "Choose folded or open for this dossier, or none for its default")
        if args.get("view") is not None and args["view"] not in dossier_defaults.VIEWS:
            raise Refusal("INVALID_ARGUMENT", "Choose cards or chat for this dossier, or none for its default")
        return dict(args)
    if kind == "aside":
        through = args.get("through", False) if not set(args) - {"through", "key", "clear_new", "keep", "done", "undo_done"} else False
        if through is not None and (isinstance(through, bool) or not isinstance(through, int) or through < 1):
            raise Refusal("INVALID_ARGUMENT", "Name the last observed message sequence, or none to bring the dossier back")
        if "clear_new" in args and (not isinstance(args["clear_new"], bool) or args["clear_new"] and through is None):
            raise Refusal("INVALID_ARGUMENT", "Clear New is a boolean on Archive, not on Bring back")
        value = {"through": through}
        if "key" in args:
            value.update(_value("place", {"key": args["key"]}))
        if "keep" in args:
            if args["keep"] is not True or through is None:
                raise Refusal("INVALID_ARGUMENT", "Keep is true with a saved hide boundary")
            value["keep"] = True
        if "done" in args:
            if args["done"] is not True or through is None or set(args) & {"key", "keep", "undo_done"}:
                raise Refusal("INVALID_ARGUMENT", "Mark done needs an observed archive boundary without moving the dossier")
            value["done"] = {"manual": True}
        if "undo_done" in args:
            _identifier(args["undo_done"], "Done operation")
            if set(args) - {"through", "keep", "undo_done"}:
                raise Refusal("INVALID_ARGUMENT", "Undo restores the Done archive without moving the dossier")
        # Clear New is a reading act, separate from the saved placement.
        return value
    if kind == "star":
        return _flag(args, "starred", "Name one message and whether it is starred")
    if kind == "trash":
        if set(args) - {"trashed", "through"} or type(args.get("trashed")) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Say whether the dossier is in Trash")
        if "through" in args and (not args["trashed"] or type(args["through"]) is not int or args["through"] < 1):
            raise Refusal("INVALID_ARGUMENT", "Name the last observed message sequence when moving to Trash")
        return {"trashed": args["trashed"]}
    if kind == "deal":
        return _flag(args, "dealt", "Name one message and whether its stack is dealt with")
    if kind == "fold":
        return _flag(args, "folded", "Name one message and whether it is folded")
    if kind == "place":
        key = args.get("key") if set(args) == {"key"} else False
        if key is not None and (isinstance(key, bool) or not isinstance(key, (int, float)) or not math.isfinite(key) or abs(key) > PLACE_BOUND):
            raise Refusal("INVALID_ARGUMENT", "Name one stack and the number it is kept at, or none to let new replies move it")
        return {"key": key}
    if kind == "name":
        name = args.get("name") if set(args) in ({"name"}, {"name", "minted"}) else None
        if not isinstance(name, str) or args.get("minted", True) is not True:
            raise Refusal("INVALID_ARGUMENT", "Name one stack and its short name, or an empty name for its first line")
        name = " ".join(name.split())
        if len(name) > NAME_CHARS:
            raise Refusal("INVALID_ARGUMENT", "A short name is at most %d characters" % NAME_CHARS)
        if "minted" not in args:
            return {"name": name}
        if not MINT_WORDS[0] <= len(name.split()) <= MINT_WORDS[1]:
            raise Refusal("INVALID_ARGUMENT", "A minted name is %d to %d words" % MINT_WORDS)
        return {"name": name, "minted": True}
    into = args.get("into", False) if set(args) == {"into"} else False
    if into is not None:
        if into is False:
            raise Refusal("INVALID_ARGUMENT", "Name the stack to join and a message of the stack it joins, or none to split it back out")
        _identifier(into, "into")
    return {"into": into}


def _manual_done(prior, through, operation_id):
    """Keep a repeated mark's identity and a delegated archive's original attribution."""
    existing = prior.get("done") or {}
    if existing.get("manual") and prior["through"] == through:
        # An acknowledgement can advance the revision of this same action.
        done, undo_request = existing, prior.get("done_undo_request")
    else:
        done = {"manual": True, "operation_id": operation_id}
        undo_request = ({"through": prior["through"], "request": prior["request"]}
                        if "request" in prior else None)
    value = {"through": through, "done": done}
    if prior["through"] == through and "request" in prior:
        value["request"] = prior["request"]
    return value, undo_request


def _shown(kind, row):
    """An act's row as a reader reads it, in the item's `acts` fields."""
    value = json.loads(row["value"])
    if kind == "level":
        return {"level": value["level"], "view": value.get("view")}
    if kind == "aside":
        by = (value.get("request") or {}).get("agent_id")
        shown = {"aside": value["through"]}
        if "until_ms" in value:
            if value["until_ms"] <= _now_ms():
                return {"aside": None}
            shown["aside_until_ms"] = value["until_ms"]
        if value.get("keep") is True:
            shown["aside_keep"] = True
        if value.get("done"):
            shown["aside_done"] = value["done"]
        # A reader can mark an agent archive Done. Its request then credits
        # the archive Undo will restore, not the current Done.
        if by and not value.get("done_undo_request"):
            shown["archived_by"] = by
        return shown
    if kind == "star":
        return {"starred": value["starred"]}
    if kind == "trash":
        return {"trashed": value["trashed"]}
    if kind == "deal":
        return {"dealt": value["dealt"]}
    if kind == "fold":
        return {"folded": value["folded"]}
    if kind == "place":
        return {"placed": value["key"]}
    if kind == "name":
        if not value["name"]:
            return {"name": None}
        # A minted name says so; a typed one, and every name an older Core kept, reads as it always did.
        return {"name": dict({"text": value["name"], "by": row["actor_id"], "at_ms": row["at_ms"]}, **({"minted": True} if value.get("minted") is True else {}))}
    return {"joined": {"into": value["into"], "by": row["actor_id"], "at_ms": row["at_ms"]} if value["into"] else None}


def _current_rows(db, actor, message_ids, *, page_lookup, summary):
    if page_lookup or not summary:
        # Seek once per distinct kind and owner in the unique
        # (message_id,kind,owner,revision) index. An old dossier can have
        # thousands of edits to one cover, none of which need decoding here.
        return db.execute("""
            WITH RECURSIVE kinds(mid,kind) AS (
              SELECT r.value,(SELECT min(kind) FROM message_acts WHERE message_id=r.value)
              FROM json_each(:ids) r
              UNION ALL
              SELECT k.mid,(SELECT min(kind) FROM message_acts WHERE message_id=k.mid AND kind>k.kind)
              FROM kinds k WHERE k.kind IS NOT NULL
            ), owners(owner) AS (SELECT '' UNION SELECT :actor)
            SELECT a.* FROM kinds k CROSS JOIN owners o CROSS JOIN message_acts a
            ON a.id=(SELECT id FROM message_acts WHERE message_id=k.mid AND kind=k.kind AND owner=o.owner
                     ORDER BY revision DESC LIMIT 1)
            WHERE k.kind IS NOT NULL""", {"ids": json.dumps(message_ids), "actor": actor}).fetchall()
    # Drive lightweight list reads from the requested IDs.
    return db.execute(
        "SELECT a.* FROM json_each(?) requested CROSS JOIN message_acts a ON a.message_id=requested.value "
        "WHERE a.owner IN ('',?) AND a.revision="
        "(SELECT max(b.revision) FROM message_acts b WHERE b.message_id=a.message_id AND b.kind=a.kind AND b.owner=a.owner)",
        [json.dumps(message_ids), actor]).fetchall()


def current_acts(db, actor, message_ids, *, source_items=True, section_times=True, context=None, page_lookup=False):
    """{message_id: acts} for each message with any act as it stands for actor: their own and the topic's."""
    context = {} if context is None else context
    cache = context.setdefault('acts', {}).setdefault((source_items, section_times), {})
    requested = list(dict.fromkeys(message_ids))
    message_ids = [mid for mid in requested if mid not in cache]
    found = {}
    if not message_ids:
        return {mid: cache[mid] for mid in requested if cache.get(mid) is not None}
    rows = _current_rows(db, actor, message_ids, page_lookup=page_lookup, summary=not source_items and not section_times)
    owners, shipment_topics, preview_topics, settlement_waits = {}, {}, {}, {}
    links = None
    if page_lookup and source_items:
        from .ask_choice_views import cover_answer_links
        covers = [row["message_id"] for row in rows if row["kind"] == "cover"]
        if len(covers) > 1:
            links = cover_answer_links(db, covers)
    heroes = set()
    for row in rows:
        kind = row["kind"]
        acts = found.setdefault(row["message_id"], dict(EMPTY))
        if kind == "cover":
            # A dossier's cover (item 624): as this reader reads it, with the outcome's owner, whose 👍 or word gives Done.
            if row["topic_id"] not in owners:
                owners[row["topic_id"]] = db.execute(
                    "SELECT w.owner_id,t.archived,a.name AS owner_name FROM topics t "
                    "JOIN workspaces w ON w.id=t.workspace_id LEFT JOIN actors a ON a.id=w.owner_id WHERE t.id=?",
                    (row["topic_id"],)).fetchone()
            owner = owners[row["topic_id"]]
            raw = json.loads(row["value"])
            credit = raw.get("revision_entry", {}).get("credit", {})
            value = cover_values.stored_value(raw)
            if section_times and value.get("sections") and "section_written_ms" not in value:
                value["section_written_ms"] = cover_values.section_written_times(db, row["message_id"], value)
            acts["cover"] = cover_values.shown(db, actor, value, credit.get("by", row["actor_id"]),
                                               credit.get("at_ms", row["at_ms"]), owner["owner_id"], archived=bool(owner["archived"]),
                                               root=row["message_id"], owner_name=owner["owner_name"])
            if acts["cover"] and value.get("hero"):
                hero = value["hero"]
                heroes.add((row["message_id"], hero["message_id"], hero["media_id"]))
            if actor == owner["owner_id"] and acts["cover"] and cover_values.item_shipment_payload(acts["cover"]["payload"]):
                shipment_topics.setdefault(row["topic_id"], {})[row["message_id"]] = acts["cover"]["payload"]
                settlement_waits[row["message_id"]] = value["waiting"]
            if acts["cover"] and cover_values.pending_preview(acts["cover"]["payload"]):
                preview_topics.setdefault(row["topic_id"], {})[row["message_id"]] = acts["cover"]["payload"]
                settlement_waits[row["message_id"]] = value["waiting"]
            if acts["cover"] is None and (nature := value.get("birth", {}).get("nature")):
                acts["cover_nature"] = nature
            if source_items:
                from .ask_choice_views import cover_answers
                answers = cover_answers(db, actor, row["message_id"], links=links)
                if answers:
                    acts["answered_choices"] = answers
                    if acts["cover"] is None:
                        # Clearing the last linked wait still records a cover revision.
                        acts["answered_choices_at_ms"] = row["at_ms"]
        elif kind in ("cover_refresh", "message_refresh"):
            acts[kind] = json.loads(row["value"])
        elif kind == "place":
            if "place_floor" not in context:
                context["place_floor"] = dossier_order.place_floor(db, actor)
            if row["id"] > context["place_floor"]:
                acts.update(_shown(kind, row))
        else:
            acts.update(_shown(kind, row))
        acts[kind + "_revision"] = row["revision"]
    if source_items:
        from .dossier_tags import shown_tags
        for message_id, tags in shown_tags(db, actor, message_ids).items():
            found.setdefault(message_id, dict(EMPTY))["tags"] = tags
    from .source_item_covers import bulk_sequence, payload_releases, project, release_destination, source_sequences_by_root, sources_by_root
    from .preview_answers import preview_answers
    roots = context.setdefault('roots', StackRoots(db, actor))
    # Keep the saved reference out of every response unless the same picture
    # is still visible on that message in this dossier. Removing a picture
    # or moving a reply out of the dossier must not substitute a new hero.
    if heroes:
        sources = sorted({mid for _, mid, _ in heroes if not withheld(mid)})
        roots.prefetch(sources)
        for mid, image in cover_values.cover_pictures(db, actor, sources):
            root = roots.root(mid)
            if (root, mid, image["id"]) in heroes:
                found[root]["cover"]["hero"] = {"message_id": mid, "image": image}
    live_payloads = payload_releases(db, actor, shipment_topics, roots)
    for mid, answer in preview_answers(db, actor, preview_topics).items():
        found[mid]["cover"] = cover_values.shown_preview_answer(found[mid]["cover"], settlement_waits[mid], mid, answer)
    for mid, shipment in live_payloads.items():
        cover = found[mid]["cover"]
        found[mid]["cover"] = cover_values.shown_item_shipment(
            cover, settlement_waits[mid], mid, release_destination(db, actor, shipment))
    snapshots = context.setdefault('clocks', {})
    bulk = context.setdefault('bulk', {})
    dossiers = context.setdefault('dossiers', {})
    by_topic = {}
    if source_items:
        if page_lookup:
            roots.prefetch_paths(message_ids)
        root_ids = [mid for mid in message_ids if roots.root(mid) == mid]
        if root_ids:
            for row in db.execute("SELECT m.id,m.topic_id,m.seq FROM json_each(?) r CROSS JOIN messages m ON m.id=r.value",
                                  (json.dumps(root_ids),)):
                by_topic.setdefault(row['topic_id'], {})[row['id']] = row['seq']
    for topic, topic_roots in by_topic.items():
        sources = sources_by_root(db, actor, topic, topic_roots, roots)
        clock_roots = sources.keys() | (topic_roots.keys() & live_payloads.keys())
        member_sequences = source_sequences_by_root(db, actor, topic, clock_roots, roots)
        if topic not in snapshots:
            snapshots[topic] = _seen_acts(db, actor, topic)
        if topic not in bulk:
            bulk[topic] = bulk_sequence(db, actor, topic)
        for mid, latest in topic_roots.items():
            acts = found.setdefault(mid, dict(EMPTY))
            member_sequence = member_sequences.get(mid, 0)
            sequence = max(bulk[topic], member_sequence)
            if mid in sources:
                acts['cover'] = project(db, actor, mid, acts['cover'], relations=sources[mid])
                # An unreadable destination alone leaves exactly the same public
                # clock as a root with no linked item. A revocation's bulk clock
                # still overtakes the admitted snapshot even if its rows disappear.
                if (acts['cover'] or {}).get('items') or member_sequence:
                    if mid not in dossiers:
                        dossiers[mid] = _position_dossier(db, actor, mid, acts, roots, context)
                    latest = dossiers[mid][0] or 0
            acts['cover_read_seq'] = [snapshots[topic], sequence, latest]
    writers = {}
    if page_lookup:
        # Include projected covers and pending refreshes, not just authored covers.
        ids = [mid for mid, acts in found.items() if acts["cover"] is not None or acts["cover_revision"]]
        if ids:
            writers = dict(db.execute("SELECT w.message_id,w.actor_id FROM json_each(?) r "
                                      "CROSS JOIN cover_writers w ON w.message_id=r.value", (json.dumps(ids),)))
    for message_id, acts in found.items():
        from .removal import unsent
        if acts['joined'] is not None and unsent(db, acts['joined']['into']):
            acts['joined'] = None
        if acts["cover"] is None and acts["cover_revision"] > 0 and (acts["cover_refresh"] or {}).get("state") == "pending":
            acts["cover"] = dict(cover_values.EMPTY_COVER, by=None, at_ms=None, owner=None)
            # The request remains visible; no cleared words are restored.
            acts["cover"]["owner"] = db.execute("SELECT w.owner_id FROM topics t JOIN workspaces w ON w.id=t.workspace_id JOIN messages m ON m.topic_id=t.id WHERE m.id=?", (message_id,)).fetchone()[0]
        if acts["cover"] is not None:
            if not page_lookup:
                row = db.execute("SELECT actor_id FROM cover_writers WHERE message_id=?", (message_id,)).fetchone()
                writers[message_id] = row[0] if row else None
            acts["cover"].update(root_id=message_id, revision=acts["cover_revision"],
                                 writer=writers.get(message_id), refresh=acts["cover_refresh"],
                                 refresh_revision=acts["cover_refresh_revision"])
    for mid in message_ids:
        cache[mid] = found.get(mid)
    return {mid: cache[mid] for mid in requested if cache.get(mid) is not None}


def act_fields(db, actor, items, *, batch_roots=False, context=None):
    """Add `acts` to every item of one page of a topic's messages."""
    context = {} if context is None else context
    ids = [item["id"] for item in items]
    if batch_roots:
        context.setdefault('roots', StackRoots(db, actor)).prefetch(ids)
    found = current_acts(db, actor, ids, context=context)
    for item in items:
        item["acts"] = found.get(item["id"], dict(EMPTY))
    positions = stack_positions(db, actor, items, context=context)
    for item in items:
        item["stack_position"] = positions[item["id"]]


# Where the rule of a message waiting for a reply begins (item 475, docs/topic-reading.md, "Waiting for a reply"):
# the sequence of the first message posted by a release that holds it, written once, by that post, and never moved.
# A message before it was in the store when the rule shipped and never waits, so nothing already there starts
# pulsing; a store no such release has posted to has none, and no message there waits. The key names the shipping
# that writes it (item 597, 475's re-ship): release 83 shipped 475 under "reply_wait_from_seq" and release 84 took it
# out, leaving that value in the store, so this release starts from its own first post and never reads 83's.
WAIT_FROM_KEY = "reply_wait_from_seq.597"


def record_wait_start(db, seq):
    """Called by every post (Conversation._publish) with its message's sequence: the first one records where the
    rule of waiting for a reply begins; every later one leaves it as it is."""
    db.execute("INSERT OR IGNORE INTO metadata(key,value) VALUES (?,?)", (WAIT_FROM_KEY, str(seq)))


def awaiting_fields(db, actor, topic, items):
    """Add `awaiting_reply` to every item of one page, after act_fields has placed each in its dossier (item 475,
    docs/topic-reading.md, "Waiting for a reply"). True on a message of the reader's own, on the record (not a
    whisper), posted from where the rule begins (WAIT_FROM_KEY), in either topic kind,
    that an agent received (a delivery of its first revision to an agent: one it was addressed to, or one taking part
    and switched on when it was sent), until the first reply from anyone else. A reply is what Theseus already reads
    as answering a message: a message by someone else the reader can see after it in its dossier, one whose reply_to
    names it wherever it is stacked (as the Conversation's Answered reads an answer), a message on the record by
    someone else after it that names the reader (an Ask or a Tell to them), or an agent's thumbs-up on it, its "got
    it" (one given counts after it is taken back: the first reply was made). False on every other message. It is read
    from what is stored, never stored: showing it changes nothing. An addressed Ask's folded summary additionally
    uses awaiting_ask_reply, based on the same delivery facts, direct reply links and agent thumbs. A later
    unrelated message can end the general card wait while this Ask still awaits its answer."""
    start = db.execute("SELECT value FROM metadata WHERE key=?", (WAIT_FROM_KEY,)).fetchone()
    own = [item for item in items if item["author_id"] == actor and not item.get("whisper") and not item.get('removal')
           and start is not None and item["seq"] >= int(start[0])]
    received, answered, named = set(), set(), None
    if own:
        ids = [item["id"] for item in own]
        marks = ",".join("?" * len(ids))
        received = {row[0] for row in db.execute(
            "SELECT DISTINCT d.message_id FROM deliveries d JOIN actors a ON a.id=d.recipient_id "
            "WHERE d.message_id IN (%s) AND d.revision=1 AND a.kind='agent'" % marks, ids)}
        answered = {row[0] for row in db.execute(
            "SELECT DISTINCT m.reply_to FROM messages m INDEXED BY message_reply_links WHERE m.reply_to IN (%s) "
            "AND m.author_id<>:actor AND %s" % (",".join(":m%d" % n for n in range(len(ids))), VISIBLE)
            + " AND " + NOT_RUN_NOTICE.format(m="m"),
            dict({"actor": actor}, **{"m%d" % n: mid for n, mid in enumerate(ids)}))}
        answered |= {row[0] for row in db.execute(
            "SELECT DISTINCT r.message_id FROM message_reactions r JOIN actors a ON a.id=r.actor_id "
            "WHERE r.message_id IN (%s) AND r.kind='thumb' AND a.kind='agent'" % marks, ids)}
        # The newest message on the record by anyone but the reader, from the topic's summary (work.py: the latest
        # message, or the latest by someone other than its author): a message naming the reader can be no newer, so
        # what is read below lies between the reader's oldest message here and it, however the topic grows after.
        newest = db.execute("SELECT CASE WHEN l.author_id<>:actor THEN l.seq ELSE o.seq END FROM topic_summaries s "
                            "LEFT JOIN messages l ON l.id=s.latest_message_id LEFT JOIN messages o ON o.id=s.other_message_id "
                            "WHERE s.topic_id=:topic", {"actor": actor, "topic": topic["id"]}).fetchone()
        lowest = min(item["seq"] for item in own)
        if newest is not None and newest[0] is not None and newest[0] > lowest:
            named = db.execute("SELECT max(n.seq) FROM message_addressees n CROSS JOIN messages m ON m.seq=n.seq "
                               "WHERE n.topic_id=? AND n.actor_id=? AND n.seq>? AND n.seq<=? AND m.author_id<>? AND m.private_to IS NULL",
                               (topic["id"], actor, lowest, newest[0], actor)).fetchone()[0]
    named_agents = set()
    if own:
        named_agents = {row[0] for row in db.execute(
            "SELECT m.id FROM messages m JOIN json_each(m.addressees) n JOIN actors a ON a.id=n.value "
            "WHERE m.id IN (%s) AND a.kind='agent'" % marks, ids)}
    unattended = {item["id"] for item in own} - received - named_agents
    waiting_asks = (received - answered) & named_agents
    others = {}
    for item in items:
        item["no_agent_notified"] = item["id"] in unattended
        item["awaiting_reply"] = False
        if item["author_id"] == actor and item.get("added_edit_asks"):
            original_wait = bool((item.get("question") or {}).get("waiting_on"))
            if item.get("intent") == "ask":
                item["awaiting_ask_reply"] = original_wait
            item["awaiting_reply"] = original_wait or item.get("awaiting_edit_ask", False)
            continue
        if (item.get("question") or {}).get("check_closed"):
            if item["author_id"] == actor:
                item["awaiting_ask_reply"] = False
            continue
        if item["author_id"] == actor and item.get("intent") == "ask" and item.get("addressees"):
            item["awaiting_ask_reply"] = item["id"] in waiting_asks
        if item["id"] not in received or item["id"] in answered or named is not None and named > item["seq"]:
            continue
        root = item["stack_position"]["root_id"]
        if root not in others:
            others[root] = _dossier(db, actor, root)[1]
        item["awaiting_reply"] = others[root] is None or others[root] < item["seq"]


_LATEST_STACK_JOIN = ("(SELECT json_extract(a.value,'$.into') FROM message_acts a WHERE a.message_id=m.id "
                      "AND a.kind='join' AND a.owner='' ORDER BY revision DESC LIMIT 1)")
# A reader's effective parent. No match means m opens its own dossier.
VISIBLE_STACK_PARENT = ("p.id=coalesce(nullif(" + _LATEST_STACK_JOIN + ",''),m.reply_to) "
                        "AND p.topic_id=m.topic_id AND " + VISIBLE.replace("m.", "p."))
_MIN_ROOT_BATCH = 8


class StackRoots:
    def __init__(self, db, actor):
        self.db, self.actor, self.roots = db, actor, {}
        self.parents = {}

    def prefetch(self, ids, *, minimum=_MIN_ROOT_BATCH):
        # Read only the distinct edges reached from the opening window. Leave
        # ordering, memoization and cycle/depth decisions to root().
        frontier = {mid for mid in ids if mid not in self.parents and mid not in self.roots}
        if len(frontier) < minimum:
            return
        for _ in range(JOIN_DEPTH):
            if not frontier:
                return
            rows = self.db.execute(
                "SELECT m.id AS child, p.id, p.author_id, p.private_to, r.kind AS removal "
                "FROM json_each(?) wanted CROSS JOIN messages m ON m.id=wanted.value "
                "LEFT JOIN messages p ON p.id=coalesce(nullif(" + _LATEST_STACK_JOIN + ",''),m.reply_to) "
                "AND p.topic_id=m.topic_id LEFT JOIN message_removals r ON r.message_id=p.id",
                (json.dumps(sorted(frontier)),))
            next_ids = set()
            for row in rows:
                parent = row["id"] if row["id"] and visible(row, self.actor) and row["removal"] != "unsent" else None
                self.parents[row["child"]] = parent
                if parent:
                    next_ids.add(parent)
            frontier = {mid for mid in next_ids if mid not in self.parents and mid not in self.roots}

    def prefetch_paths(self, ids):
        """Follow even a single long reply chain in one read for a scoped page."""
        frontier = {mid for mid in ids if mid not in self.parents and mid not in self.roots}
        if not frontier:
            return
        # UNION visits each (child, effective parent) edge once even
        # for converging paths or a cycle. The seed rows carry only an ID.
        # Bound speculative work and let _parent seek any uncached edges.
        rows = self.db.execute(
            "WITH RECURSIVE edges(child,parent) AS ("
            " SELECT NULL,value FROM json_each(:ids) UNION "
            " SELECT m.id,p.id FROM edges e CROSS JOIN messages m ON m.id=e.parent "
            " LEFT JOIN messages p ON " + VISIBLE_STACK_PARENT +
            " LIMIT :budget) SELECT child,parent FROM edges WHERE child IS NOT NULL",
            {"ids": json.dumps(sorted(frontier)), "actor": self.actor, "budget": len(frontier) * (1 + JOIN_DEPTH)})
        self.parents.update(rows)

    def _parent(self, mid):
        if mid in self.parents:
            return self.parents[mid]
        row = self.db.execute(
            "SELECT p.id FROM messages m JOIN messages p ON " + VISIBLE_STACK_PARENT + " WHERE m.id=:child",
            {"child": mid, "actor": self.actor}).fetchone()
        return row["id"] if row is not None else None

    def root(self, mid):
        path, seen, at = [], set(), mid
        for _ in range(JOIN_DEPTH):
            if at in self.roots:
                at = self.roots[at]
                break
            if at in seen:
                raise Refusal("STACK_CHANGED", "This dossier has a cyclic join; read it again")
            path.append(at); seen.add(at)
            parent = self._parent(at)
            if not parent:
                break
            at = parent
        else:
            raise Refusal("STACK_CHANGED", "This dossier's ancestry is too deep")
        for seen in path:
            self.roots[seen] = at
        return at


def dossiers_started_by(db, actor, ids, roots):
    """Find the reader's dossiers for these pending messages using batched edges."""
    roots.prefetch(ids)
    candidates = {}
    for mid in ids:
        try:
            candidates[mid] = roots.root(mid)
        except Refusal:
            # A broken chain cannot establish who started it.
            continue
    if not candidates:
        return set()
    root_ids = set(candidates.values())
    owned = {row[0] for row in db.execute(
        "SELECT m.id FROM json_each(?) wanted CROSS JOIN messages m ON m.id=wanted.value "
        "WHERE m.author_id=?", (json.dumps(sorted(root_ids)), actor))}
    return {mid for mid, root in candidates.items() if root in owned}


def register_dossier_author(db):
    """Share canonical ancestry across pending messages in one database snapshot."""
    snapshot = None
    ancestry, authors = {}, {}

    def clear():
        nonlocal snapshot
        snapshot = None
        ancestry.clear()
        authors.clear()

    def author(actor, message_id, commit):
        nonlocal snapshot
        current = commit, db.total_changes
        if snapshot != current:
            clear()
            snapshot = current
        if actor not in ancestry:
            ancestry[actor] = StackRoots(db, actor)
        try:
            root = ancestry[actor].root(message_id)
        except Refusal:
            # A broken or over-deep chain cannot establish who started it.
            return ""
        if root not in authors:
            authors[root] = db.execute("SELECT author_id FROM messages WHERE id=?", (root,)).fetchone()[0]
        return authors[root]

    db.create_function("dossier_author", 3, author)
    return clear


# The messages of the dossier :root heads that :actor can see ('' sees only those on the record): the root, the
# replies under it that no join took elsewhere, and the stacks joined into it, and theirs in turn. Both recursive arms
# seek indexed children of the current member. The join arm accepts only the latest act; a nonempty join overrides
# reply ancestry. The unary + drops the CTE column's affinity so SQLite can seek the JSON expression index.
def dossier_members(seed, *, carried=()):
    columns = "".join("," + field for field in carried)
    inherited = "".join(",p." + field for field in carried)
    return f"""
        WITH RECURSIVE members(id{columns}) AS (
          """ + seed + """
          UNION
          SELECT m.id""" + inherited + """ FROM members p JOIN messages m ON m.reply_to=p.id
          JOIN messages parent ON parent.id=p.id AND parent.topic_id=m.topic_id
          WHERE """ + VISIBLE + """
            AND coalesce((SELECT json_extract(a.value,'$.into') FROM message_acts a
              WHERE a.message_id=m.id AND a.kind='join' AND a.owner='' ORDER BY revision DESC LIMIT 1),'')=''
          UNION
          SELECT m.id""" + inherited + """ FROM members p CROSS JOIN message_acts a INDEXED BY stack_joins
            ON json_extract(a.value,'$.into')=+p.id AND a.kind='join'
          JOIN messages m ON m.id=a.message_id JOIN messages parent ON parent.id=p.id AND parent.topic_id=m.topic_id
          WHERE a.owner='' AND a.revision=(SELECT max(b.revision) FROM message_acts b WHERE b.message_id=a.message_id AND b.kind='join' AND b.owner='')
            AND """ + VISIBLE + """
        )"""


MEMBERS = dossier_members("SELECT :root")


# A person's closed or archived dossier returns for a new visible message
# from someone else that names them or answers one of their messages.
ARCHIVE_RETURN = ("m.seq>:through AND m.author_id<>:actor AND ("
                  "EXISTS (SELECT 1 FROM message_addressees a "
                  "WHERE a.topic_id=m.topic_id AND a.actor_id=:actor AND a.seq=m.seq) OR "
                  "EXISTS (SELECT 1 FROM messages parent WHERE parent.id=m.reply_to AND parent.author_id=:actor))")


def human_reader(db, actor, context):
    if "human_reader" not in context:
        context["human_reader"] = bool(db.execute(
            "SELECT 1 FROM actors WHERE id=? AND kind='human'", (actor,)).fetchone())
    return context["human_reader"]


def _dossier_totals(db, actor, root, *, return_after=None):
    latest_other = "max(CASE WHEN m.author_id<>:actor THEN m.seq END)"
    if return_after is not None:
        latest_other = "max(CASE WHEN " + ARCHIVE_RETURN + " THEN m.seq END)"
    return db.execute(MEMBERS + " SELECT max(m.seq), " + latest_other + ", count(*)"
                      " FROM members p CROSS JOIN messages m ON m.id=p.id",
                      {"root": root, "actor": actor, "through": return_after}).fetchone()


def _position_dossier(db, actor, root, acts, roots, context):
    through = acts["aside"]
    if through is not None and not acts.get("trashed") and human_reader(db, actor, context):
        latest, others, count = _dossier_totals(db, actor, root, return_after=through)
        context.setdefault("dossier_member_counts", {})[root] = count
        return latest, others
    return _dossier(db, actor, root, archive_roots=roots if through is not None else None)


def _dossier(db, actor, root, *, archive_roots=None):
    """(the newest message, the newest by someone else) the reader can see in root's dossier, as sequences or None."""
    topic = db.execute("SELECT topic_id FROM messages WHERE id=?", (root,)).fetchone()[0]
    probe = db.execute("SELECT m.id,m.seq,m.author_id FROM messages m INDEXED BY topic_messages "
                            "WHERE m.topic_id=:topic AND " + VISIBLE + " ORDER BY m.seq DESC LIMIT 32",
                            {'topic': topic, 'actor': actor})
    latest = probe.fetchone()
    roots = archive_roots if archive_roots is not None else StackRoots(db, actor)
    # The original certificate applies when the global newest message is
    # in this dossier. Only archived reads look behind an unrelated head.
    candidates = [latest] + probe.fetchall() if latest is not None and roots.root(latest['id']) == root else []
    if archive_roots is not None and latest is not None and not candidates:
        # An archived dossier may sit just behind a newer, unrelated reply.
        # Within the descending visible topic window its first member and
        # first member by someone else still certify both dossier maxima.
        newest = None
        for candidate in probe:
            try:
                candidate_root = roots.root(candidate['id'])
            except Refusal as exc:
                if exc.code != "STACK_CHANGED":
                    raise
                # Unrelated ancestry can be too deep even when the requested
                # archive can still be read by the exact recursive walk.
                break
            if candidate_root != root:
                continue
            if newest is None:
                newest = candidate['seq']
            if candidate['author_id'] != actor:
                probe.close()
                return newest, candidate['seq']
    probe.close()
    if candidates:
        other = next((row for row in candidates if row['author_id'] != actor), None)
        # Global newest visible candidates certify the maxima only when they
        # belong here. A full window of the reader's own posts proves no such
        # absence; older/other dossiers keep the exact recursive calculation.
        if other is not None and roots.root(other['id']) == root or other is None and len(candidates) < 32:
            return latest['seq'], other['seq'] if other is not None else None
    row = _dossier_totals(db, actor, root)
    return row[0], row[1]


def dossier_unread_for_roots(db, actor, topic_id, roots, wanted, *, eligible=None):
    """Unread counts and first messages for the requested dossier roots.

    Read this topic's eligible pending deliveries and marks, not its message
    history. The existing group/mark rules and canonical roots own membership;
    this read records nothing and introduces no independently saved counter.
    """
    result = {root: {"unread": 0, "oldest_unread": None} for root in wanted}
    if not result:
        return result

    def count(row):
        entry = result.get(roots.root(row["id"]))
        if entry is None:
            return
        entry["unread"] += 1
        if entry["oldest_unread"] is None or row["seq"] < entry["oldest_unread"]["seq"]:
            entry["oldest_unread"] = {key: row[key] for key in ("id", "seq", "sent_ms")}

    if eligible is None:
        eligible = list(dossier_unread_rows(db, actor, topic_id, roots=roots))
    roots.prefetch([row["id"] for row in eligible])
    for row in eligible:
        count(row)
    return result


def dossier_unread_rows(db, actor, topic_id, *, roots=None):
    """The eligible delivery and mark rows used by dossier unread counts."""
    human = human_reader(db, actor, {})
    if human:
        simple = not db.execute(
            "SELECT 1 FROM message_acts INDEXED BY topic_join_acts WHERE topic_id=? AND kind='join' LIMIT 1",
            (topic_id,)).fetchone()
        fast = simple and not db.execute(
            "SELECT 1 WHERE EXISTS (SELECT 1 FROM dossier_moves INDEXED BY moves_from_topic WHERE from_topic_id=?) "
            "OR EXISTS (SELECT 1 FROM dossier_moves INDEXED BY moves_to_topic WHERE topic_id=?)",
            (topic_id, topic_id)).fetchone()
        fallback = sent_to_person(":actor", creator="t.creator_id", parent="p",
                                  simple_ancestry=":simple", starter_test="NULL")
        eligibility = (
            "CASE WHEN t.creator_id=:actor THEN 1 "
            "WHEN :fast AND dd.unjoined_for_reader IS NOT NULL THEN dd.unjoined_for_reader "
            "ELSE " + fallback + " END"
        )
        roots = StackRoots(db, actor) if roots is None else roots
        extra_joins = (" LEFT JOIN directed_deliveries dd ON dd.delivery_seq=d.seq"
                       " CROSS JOIN topics t ON t.id=m.topic_id LEFT JOIN messages p ON p.id=m.reply_to")
    else:
        eligibility, simple, fast, extra_joins = "1", False, False, ""
    for group in unread_groups(db, actor, topic_id):
        rows = db.execute(
            "SELECT m.id,m.seq,m.sent_ms,m.author_id," + eligibility + " AS eligible "
            "FROM deliveries d INDEXED BY pending_group_topic_deliveries "
            "CROSS JOIN messages m ON m.id=d.message_id" + extra_joins +
            " WHERE d.group_id=:group AND d.topic_id=:topic AND d.state='pending' "
            "AND d.recipient_id=:actor AND d.answer_id IS NULL "
            "AND m.author_id<>:actor AND " + VISIBLE,
            {"group": group, "topic": topic_id, "actor": actor, "simple": simple, "fast": fast})
        if not human:
            yield from rows
            continue
        rows = rows.fetchall()
        unresolved = [row["id"] for row in rows if row["eligible"] is None]
        owned = dossiers_started_by(db, actor, unresolved, roots) if unresolved else set()
        yield from (row for row in rows if row["eligible"] or row["id"] in owned)
    yield from db.execute(
            "SELECT m.id,m.seq,m.sent_ms,m.author_id FROM message_marks k INDEXED BY reader_marks "
            "CROSS JOIN messages m ON m.id=k.message_id CROSS JOIN topics t ON t.id=k.topic_id "
            "CROSS JOIN workspaces w ON w.id=t.workspace_id "
            "WHERE k.actor_id=:actor AND k.topic_id=:topic AND " + MARKED_BY_MESSAGE + " AND " + VISIBLE +
            " AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id AND r.kind='unsent')",
            {"actor": actor, "topic": topic_id})


def dossier_unread_by_author(db, actor, topic_id, *, eligible=None):
    counts = {}
    if eligible is None:
        eligible = dossier_unread_rows(db, actor, topic_id)
    for row in eligible:
        author = row["author_id"]
        counts[author] = counts.get(author, 0) + 1
    return counts


def _dossier_through(db, actor, root, message):
    """The messages of root's dossier the reader can see, oldest first, as far as message: its first message, each
    message before message, and message itself. Before means as the page reads a dossier: its first message on top,
    then the rest oldest first; so of a dossier's first message, only itself."""
    if message["id"] == root:
        return [message]
    return db.execute(MEMBERS + " SELECT m.id,m.topic_id,m.seq FROM members p JOIN messages m ON m.id=p.id"
                      " WHERE m.id=:root OR m.seq<=:seq ORDER BY m.id<>:root, m.seq", {"root": root, "actor": actor, "seq": message["seq"]}).fetchall()


# How much of a dossier's first message source_dossier reads: more than its first line can take (a stack's name, and
# so a first line shown as one, is at most 200 characters), so the page's first line of it is the whole message's.
OPENING = 2000


def source_dossier(db, actor, message_id):
    """The dossier a message is in, as the Reader titles a reply there (item 550, docs/reader.md): its first message's
    id, its name typed or minted (None while nobody named it), that first message as it begins (its words cut at
    OPENING characters, held and marked as words handed out are, and its attachments), and whether the dossier is that
    one message alone. Read with the message, so the Reader names the dossier whatever of it the page has loaded,
    never by the oldest reply the page holds, and while the topic's updates are paused."""
    root = StackRoots(db, actor).root(message_id)
    name = current_acts(db, actor, [root]).get(root, EMPTY)["name"]
    first = db.execute("SELECT " + words("m", chars=OPENING) + " AS body,m.attachments,m.author_id,m.sent_ms,t.workspace_id,"
                       + wordless_sql() + " AS wordless," + OWN_WITHDRAWN_ASK + " AS own_withdrawn"
                       " FROM messages m JOIN topics t ON t.id=m.topic_id WHERE m.id=:root",
                       {"root": root, "actor": actor}).fetchone()
    count = db.execute(MEMBERS + " SELECT count(*) FROM (SELECT id FROM members LIMIT 2)", {"root": root, "actor": actor}).fetchone()[0]
    from .dossier_move import move_fields
    from .removal import value
    hidden, removal = withheld(root), value(db, root)
    attachments = [] if hidden else json.loads(first["attachments"])
    opening = {"body": first["body"], "attachments": attachments, "withheld": hidden, "removal": removal}
    if first["own_withdrawn"]:
        opening["own_withdrawn"] = True
    elif attachments and first["wordless"] and not (name or removal):
        opening.update(AttachmentTitles(db, [attachments]).fields(
            first["workspace_id"], first["author_id"], first["sent_ms"], attachments))
    return {**move_fields(db, actor, root), "root_id": root, "name": name, "first": opening, "alone": count < 2}


def first_public_agent_reply(db, root):
    """The first agent's on-record reply in the current public dossier."""
    row = db.execute(
        MEMBERS + " SELECT m.id FROM members p CROSS JOIN messages m ON m.id=p.id "
        "JOIN actors a ON a.id=m.author_id WHERE m.id<>:root AND m.reply_to IS NOT NULL "
        "AND a.kind='agent' AND EXISTS(SELECT 1 FROM messages WHERE id=:root AND private_to IS NULL) "
        "ORDER BY m.seq LIMIT 1", {"root": root, "actor": ""}).fetchone()
    return row["id"] if row is not None else None


def dossier_namer(db, root, replied=False):
    """(who mints a name for the dossier root heads, why) (item 479). The namer is None once anyone ever named it
    (`named`: a typed name wins and is never replaced, and a dossier is minted once), and before a reply on the record
    has landed in it (`unreplied`). Then it is the outcome's coordinator when Core sends it the dossier's replies
    (`coordinator`): an enabled agent taking part in the dossier's topic, as the audience of a message on the record
    is chosen (Conversation's post), so it is told to mint with the first reply it is sent. Else it is the first agent
    to reply on the record (`first_agent`), told by its own reply, and None while no agent has (`no_agent`: the first
    line stays). A whisper counts for nothing, since a name is everyone's. replied says the caller already holds a
    reply on the record in the dossier (a delivered reply), which spares the walk through its members when such a
    coordinator names it."""
    named, coordinator = db.execute(
        "SELECT EXISTS(SELECT 1 FROM message_acts WHERE message_id=:root AND kind='name' AND owner=''),"
        "(SELECT w.coordinator_id FROM messages m JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
        "JOIN actors a ON a.id=w.coordinator_id WHERE m.id=:root AND a.kind='agent' AND a.enabled "
        "AND EXISTS(SELECT 1 FROM topic_participants p WHERE p.topic_id=m.topic_id AND p.actor_id=w.coordinator_id AND p.active=1))",
        {"root": root}).fetchone()
    if named:
        return None, "named"
    if replied and coordinator is not None:
        return coordinator, "coordinator"
    # The first agent's reply if any agent has replied, else the first reply, walking as no one (actor '') so a
    # whisper is never a member. CROSS JOIN keeps the walk from the
    # dossier's members: left to itself the planner scans every message for the ORDER BY (a delivery read asks this).
    first = db.execute(MEMBERS + " SELECT m.author_id,a.kind FROM members p CROSS JOIN messages m ON m.id=p.id JOIN actors a ON a.id=m.author_id "
                       "WHERE m.id<>:root ORDER BY a.kind<>'agent',m.seq LIMIT 1", {"root": root, "actor": ""}).fetchone()
    if first is None:
        return None, "unreplied"
    if coordinator is not None:
        return coordinator, "coordinator"
    return (first["author_id"], "first_agent") if first["kind"] == "agent" else (None, "no_agent")


# What a refused mint says, by why its sender is not the namer.
NOT_THE_NAMER = {"named": ("ALREADY_NAMED", "This dossier already has a name; a minted name never replaces one, and a dossier is minted once"),
                 "unreplied": ("NOT_THE_NAMER", "Nobody has replied in this dossier yet; it is named once the first reply lands"),
                 "coordinator": ("NOT_THE_NAMER", "The outcome's coordinator, %s, names this dossier"),
                 "first_agent": ("NOT_THE_NAMER", "The first agent to reply here, %s, names this dossier"),
                 "no_agent": ("NOT_THE_NAMER", "No agent has replied in this dossier, so it keeps its first line")}


def dossier_starred(seed):
    return ("EXISTS (" + dossier_members(seed)
            + " SELECT 1 FROM members p CROSS JOIN message_acts s ON s.message_id=p.id"
            " WHERE s.kind='star' AND s.owner=:actor AND s.topic_id=:topic"
            " AND s.revision=(SELECT max(b.revision) FROM message_acts b"
            " WHERE b.message_id=s.message_id AND b.kind='star' AND b.owner=:actor)"
            " AND json_extract(s.value,'$.starred')=1)")


def starred_in(db, actor, topic, roots):
    """{root: [message ids]}: the messages of topic the reader starred and can see, oldest first, by the dossier each is
    in (roots: a StackRoots for the reader). Their own stars only, read through their index, never another reader's."""
    found = {}
    stars = [row[0] for row in db.execute(
        "SELECT a.message_id FROM message_acts a INDEXED BY reader_stars JOIN messages m ON m.id=a.message_id "
        "WHERE a.owner=:actor AND a.kind='star' AND a.topic_id=:topic AND json_extract(a.value,'$.starred')=1 "
        "AND a.revision=(SELECT max(b.revision) FROM message_acts b WHERE b.message_id=a.message_id AND b.kind='star' AND b.owner=a.owner) "
        "AND " + VISIBLE + " ORDER BY m.seq", {"actor": actor, "topic": topic})]
    roots.prefetch_paths(stars)
    for mid in stars:
        found.setdefault(roots.root(mid), []).append(mid)
    return found


def topic_stars(db, actor, topic, context):
    """Share one reader-specific star lookup per topic within a view."""
    stars = context.setdefault("stars", {})
    if topic not in stars:
        stars[topic] = starred_in(db, actor, topic, context.setdefault("roots", StackRoots(db, actor)))
    return stars[topic]


def _joined_sources(db, actor, topic, roots, context):
    """One readable source per dossier is enough to show the picker."""
    topics = context.setdefault("topics_with_joins", {})
    if topic not in topics:
        topics[topic] = db.execute(
            "SELECT 1 FROM message_acts INDEXED BY topic_join_acts WHERE topic_id=? AND kind='join' LIMIT 1",
            (topic,)).fetchone() is not None
    if not topics[topic]:
        return {}
    # Keep the original short-circuit walk for each requested root. A
    # removed message still connects its replies but cannot be split out.
    sources = context.setdefault("joined_sources", {})
    needed = [mid for mid in roots if mid not in sources]
    if needed:
        candidate = (" SELECT m.id FROM members m WHERE m.id<>r.value "
                     "AND " + _LATEST_STACK_JOIN + " IS NOT NULL "
                     "AND NOT EXISTS (SELECT 1 FROM message_removals x WHERE x.message_id=m.id)")
        rows = db.execute("SELECT r.value,(" + dossier_members("SELECT r.value") + candidate +
                          " LIMIT 1) FROM json_each(:roots) r", {"roots": json.dumps(needed), "actor": actor})
        for mid, source in rows:
            if source and withheld(source):
                # A held message cannot mask the next readable candidate.
                rest = db.execute(MEMBERS + candidate.replace("r.value", ":root"), {"root": mid, "actor": actor})
                source = next((row[0] for row in rest if not withheld(row[0])), None)
            sources[mid] = source
    return sources


def _seen_seq(db, actor, topic):
    """The newest sequence in the topic the reader can see: a whisper they are outside never moves it."""
    row = db.execute("SELECT m.seq FROM messages m INDEXED BY topic_messages WHERE m.topic_id=:topic AND " + VISIBLE +
                     " ORDER BY m.seq DESC LIMIT 1", {"topic": topic, "actor": actor}).fetchone()
    return row[0] if row else 0


def _seen_acts(db, actor, topic):
    """The newest act in the topic the reader hears of: their own and the topic's, on messages they can see."""
    from .dossier_tags import last_seen_act
    # The topic index orders acts by the *message* sequence. An edit to
    # an old root may be newest. First seek backwards over a bounded rowid
    # range. A quiet topic gets the same probe at its own covering-index
    # maximum so unrelated activity cannot turn into a global history scan.
    params = {"topic": topic, "actor": actor}
    visible = "a.topic_id=:topic AND a.owner IN ('',:actor) AND " + VISIBLE
    probe = ("SELECT a.id FROM message_acts a NOT INDEXED CROSS JOIN messages m ON m.id=a.message_id "
             "WHERE a.id>:upper-128 AND a.id<=:upper AND " + visible + " ORDER BY a.id DESC LIMIT 1")
    params["upper"] = db.execute("SELECT max(id) FROM message_acts").fetchone()[0]
    recent = db.execute(probe, params).fetchone()
    if recent is None and params["upper"] is not None:
        upper = db.execute("SELECT max(id) FROM message_acts INDEXED BY topic_acts WHERE topic_id=?", (topic,)).fetchone()[0]
        if upper is not None and upper <= params["upper"] - 128:
            params["upper"] = upper
            recent = db.execute(probe, params).fetchone()
        # A suffix of private or unsent acts must never hide the last
        # visible revision, even when it precedes both probes.
        if recent is None and upper is not None:
            recent = db.execute(
                "SELECT max(a.id) FROM message_acts a INDEXED BY topic_acts JOIN messages m ON m.id=a.message_id "
                "WHERE a.topic_id=:topic AND a.owner IN ('',:actor) AND " + VISIBLE, {"topic": topic, "actor": actor}).fetchone()
    message_act = (recent[0] or 0) if recent else 0
    return max(message_act, last_seen_act(db, actor, topic))


def _page_acts(db, actor, topic, rows):
    found = current_acts(db, actor, [row["id"] for row in rows], page_lookup=True)
    # A root's cover clock already holds this very same topic snapshot.
    # Pages containing replies alone (or nothing) still need the full clock.
    for acts in found.values():
        if "cover_read_seq" in acts:
            return found, acts["cover_read_seq"][0]
    return found, _seen_acts(db, actor, topic)


def _reader_places(db, actor, topic, *, after=None):
    """The reader's own places in the topic, on messages they can see, each (message id, its place, the place's
    revision, when it was set), the most recently set first."""
    params = {"topic": topic, "actor": actor, "after": dossier_order.place_floor(db, actor) if after is None else after}
    # Sparse placements are cheaper to find by reader. Probe only the
    # covering index before choosing, so a small topic never fetches a
    # reader's entire placement history from unrelated topics.
    many = db.execute("SELECT 1 FROM message_acts INDEXED BY reader_stars "
                      "WHERE owner=:actor AND kind='place' AND id>:after LIMIT 1 OFFSET 1024", params).fetchone()
    index = "topic_acts" if many else "reader_stars"
    return db.execute("SELECT a.message_id,json_extract(a.value,'$.key') AS placed,a.revision,a.at_ms FROM message_acts a INDEXED BY " + index +
                      " JOIN messages m ON m.id=a.message_id WHERE a.topic_id=:topic AND a.kind='place' AND a.owner=:actor AND " + VISIBLE +
                      " AND a.revision=(SELECT max(b.revision) FROM message_acts b WHERE b.message_id=a.message_id AND b.kind='place' AND b.owner=:actor)"
                      " AND a.id>:after AND json_extract(a.value,'$.key') IS NOT NULL ORDER BY a.at_ms DESC,a.id DESC", params).fetchall()


def stack_positions(db, actor, items, *, context=None):
    """{message id: its dossier's position for the reader}. `at` is the snapshot it was read at: for a dossier put
    aside, the newest message in it the reader can see (0 for one that is not, which no message moves), and the
    newest act in the topic they hear of. A whisper the reader is outside moves neither, nor does a message outside
    the dossier, so a page of earlier messages reads the same however the topic grows. `name_revision` and
    `join_revision` are its first message's, the fences a page holding only replies names and joins it on, and
    `placed` and `place_revision` the reader's own place for the dossier, on its first message, and its fence: a page
    that has not loaded that message, whatever of the dossier it has loaded, keeps the dossier where the reader put
    it (item 550). `places` lists the reader's own places on the dossier's other messages, each {message_id, placed,
    place_revision, at_ms}, the most recently set first: before item 550 a stack was placed on the message heading it,
    a reply or a stack later joined into the dossier, and while the first message carries no place the page sorts the
    dossier by them, and Let new replies move it takes each away. The reader's starred messages (item 635), loaded or not,
    light the title star. A starred archive in a topic keeps its saved position in the Dock.
    """
    context = {} if context is None else context
    roots = context.setdefault('roots', StackRoots(db, actor))
    acts_at, aggregates = context.setdefault('clocks', {}), context.setdefault('dossiers', {})
    stars, places, positions, result = {}, {}, {}, {}
    roots.prefetch_paths(item["id"] for item in items)
    root_ids = {item['id']: roots.root(item['id']) for item in items}
    root_acts = current_acts(db, actor, root_ids.values(), context=context, page_lookup=True)
    from .dossier_move import moves_by_root
    by_topic = {}
    for item in items:
        by_topic.setdefault(item["topic_id"], set()).add(root_ids[item["id"]])
    moves = moves_by_root(db, actor, list(dict.fromkeys(root_ids.values())))
    orders, sources, defaults = {}, {}, {}
    for topic, requested in by_topic.items():
        defaults[topic] = dossier_defaults.preferences(db, actor, topic, context)
        orders.update(dossier_order.ranks(db, actor, topic, requested))
        sources.update(_joined_sources(db, actor, topic, requested, context))
    for item in items:
        topic = item["topic_id"]
        if topic not in stars:
            if topic not in acts_at:
                acts_at[topic] = _seen_acts(db, actor, topic)
            stars[topic] = topic_stars(db, actor, topic, context)
            if "place_floor" not in context:
                context["place_floor"] = dossier_order.place_floor(db, actor)
            placed = _reader_places(db, actor, topic, after=context["place_floor"])
            roots.prefetch_paths(row["message_id"] for row in placed)
            for row in placed:
                places.setdefault(roots.root(row["message_id"]), []).append(
                    {"message_id": row["message_id"], "placed": row["placed"], "place_revision": row["revision"], "at_ms": row["at_ms"]})
        root = root_ids[item['id']]
        if root not in positions:
            acts = root_acts.get(root, EMPTY)
            through, starred = acts["aside"], stars[topic].get(root, [])
            if through is not None and root not in aggregates:
                aggregates[root] = _position_dossier(db, actor, root, acts, roots, context)
            latest, others = aggregates[root] if through is not None else (0, None)
            below = through is not None and (others is None or others <= through)
            member_count = context.get("dossier_member_counts", {}).get(root)
            # The dossier's name and its cover (items 470, 624) ride with its place, so a page holding only its
            # replies shows them; read as this reader reads its first message, the root they can see.
            order = orders[root]
            trash = {key: acts[key] for key in ("trashed", "trash_revision")} if "trash_revision" in acts else {}
            source = sources.get(root)
            positions[root] = {**moves[root], **trash,
                               **({"member_count": member_count} if below and member_count is not None else {}),
                               **({"joined_source_id": source} if source else {}),
                               **{field: acts[field] for field in
                                  ("answered_choices", "answered_choices_at_ms", "archived_by", "aside_keep", "aside_done", "aside_until_ms") if field in acts},
                               "root_id": root, "through": through, "aside_revision": acts["aside_revision"],
                               "name": acts["name"], "name_revision": acts["name_revision"], "join_revision": acts["join_revision"],
                               "placed": acts["placed"], "place_revision": acts["place_revision"],
                               "level": acts["level"], "level_revision": acts["level_revision"],
                               "view": acts["view"] or dossier_defaults.resolve(defaults[topic], order["root_seq"]),
                               "places": [each for each in places.get(root, []) if each["message_id"] != root],
                               "starred": starred,
                               "order_key": order["key"],
                               "order_tie": order["tie"],
                               "order_entry_key": order["entry_key"],
                               "cover": acts["cover"], "cover_revision": acts["cover_revision"],
                               "cover_read_seq": acts.get("cover_read_seq", 0),
                               "cover_refresh_revision": acts["cover_refresh_revision"],
                               "below": below,
                               "at": {"messages": latest, "acts": acts_at[topic]}}
        result[item["id"]] = positions[root]
    return result


# Only a complete directive names a dossier explicitly. An example, quote
# or ambiguous title cannot grant access outside the request's topic.
_ARCHIVE_ID = r"m-[A-Za-z0-9_-]{1,198}"
_ARCHIVE_LINK = r"/?\?topic=[A-Za-z0-9_-]{1,200}&message=" + _ARCHIVE_ID + r"(?:&land=dossier)?"
_ARCHIVE_TARGET = rf"(?:{_ARCHIVE_ID}|\x60{_ARCHIVE_ID}\x60|{_ARCHIVE_LINK}|\[[^\[\]\r\n]{{1,200}}\]\({_ARCHIVE_LINK}\))"
_ARCHIVE_SEPARATOR = r"(?:[ \t]*,[ \t]*(?:and[ \t]+)?|[ \t]+and[ \t]+)"
_ARCHIVE_DIRECTIVE = re.compile(
    r"(?:please[ \t]+)?archive[ \t]+(?:(?:my[ \t]+)?dossiers?[ \t]+)?"
    rf"({_ARCHIVE_TARGET}(?:{_ARCHIVE_SEPARATOR}{_ARCHIVE_TARGET})*)",
    re.I | re.ASCII,
)
_ARCHIVE_LINK_IDS = re.compile(r"\?topic=([A-Za-z0-9_-]+)&message=(" + _ARCHIVE_ID + r")(?:&land=dossier)?\)?$")


def _archive_request_targets(body, agent):
    if len(body) > 8000:
        return set()
    words = re.sub(r"^@" + re.escape(agent) + r"[, \t]+", "", body.strip(), count=1)
    targets = set()
    for line in words.splitlines():
        if not line.strip():
            continue
        directive = _ARCHIVE_DIRECTIVE.fullmatch(line.strip().removesuffix("."))
        if not directive:
            return set()
        for target in re.findall(_ARCHIVE_TARGET, directive[1], re.I | re.ASCII):
            link = _ARCHIVE_LINK_IDS.search(target)
            targets.add((link[2], link[1]) if link else (target.strip("\x60"), None))
    return targets


def _archive_edit_key(message, revision):
    return "archive_request_edit.v1:%s:%d" % (message, revision)


def record_archive_request_edit(db, message, revision, body):
    """Record the send and act boundaries at a reader's edit of an archive directive."""
    author = db.execute("SELECT addressees,writer_id FROM messages WHERE id=?", (message,)).fetchone()
    if author["writer_id"] is not None or not any(_archive_request_targets(body, each)
                                                for each in json.loads(author["addressees"])):
        return
    boundary = db.execute("SELECT (SELECT coalesce(max(seq),0) FROM messages), "
                          "(SELECT coalesce(max(id),0) FROM message_acts)").fetchone()
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (_archive_edit_key(message, revision), json.dumps(tuple(boundary))))


def _archive_grant(db, request, revision, edited_ms, original, agent, root, topic):
    # Wording edits retain the old boundary. Removing and adding the name
    # starts a fresh grant for a dossier this request has never archived.
    while revision > 1:
        old_body, old_time = words_at(db, request, revision - 1, plain=True)
        targets = _archive_request_targets(old_body, agent)
        if (root, None) not in targets and (root, topic) not in targets:
            break
        revision -= 1
        edited_ms = old_time
    if revision == 1:
        return revision, original["seq"], None, original["sent_ms"], None
    snapshot = db.execute("SELECT value FROM metadata WHERE key=?", (_archive_edit_key(request, revision),)).fetchone()
    if snapshot is None:
        # An old edit has milliseconds but no exact boundary within a tick.
        return revision, original["seq"], None, edited_ms, edited_ms
    message_seq, act_id = json.loads(snapshot["value"])
    return revision, message_seq, act_id, edited_ms, None


class Stacks:
    def _acted_message(self, db, actor, target, *, topic=None):
        """The message an act names, read only by someone who reads its topic; refused as unknown otherwise."""
        if set(target) != {"message_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name one message")
        message_id = _identifier(target["message_id"], "message_id")
        message = db.execute("SELECT id,topic_id,seq,author_id,private_to,reply_to,addressees FROM messages WHERE id=?", (message_id,)).fetchone()
        # A whisper someone is not in is refused as an unknown message.
        from .removal import unsent
        if message is None or not visible(message, actor) or unsent(db, message_id):
            raise Refusal("FORBIDDEN", "No permission for this message")
        # Acts live in a topic the person reads; a message read only because it was sent to them by name has none.
        if topic is None:
            topic = self._topic(db, actor, message["topic_id"])
        elif message["topic_id"] != topic["id"]:
            raise Refusal("FORBIDDEN", "No permission for this message")
        return message, topic

    def _act_revision(self, db, message_id, kind, owner):
        row = db.execute("SELECT max(revision) FROM message_acts WHERE message_id=? AND kind=? AND owner=?", (message_id, kind, owner)).fetchone()
        return row[0] or 0

    def _act_value(self, db, message_id, kind, owner):
        row = db.execute("SELECT value FROM message_acts WHERE message_id=? AND kind=? AND owner=? ORDER BY revision DESC LIMIT 1",
                         (message_id, kind, owner)).fetchone()
        return json.loads(row[0]) if row else None

    def _join_loop(self, db, message, into):
        """Whether joining message into the stack of `into` would put a stack inside itself: the chain from `into`,
        through each message's join or else what it answers in the topic, reaches message."""
        at, seen = into, set()
        for _ in range(JOIN_DEPTH):
            if at == message["id"]:
                return True
            if at in seen:
                return False
            seen.add(at)
            joined = self._act_value(db, at, "join", "")
            if joined and joined["into"]:
                at = joined["into"]
                continue
            row = db.execute("SELECT p.id FROM messages m JOIN messages p ON p.id=m.reply_to AND p.topic_id=m.topic_id WHERE m.id=?", (at,)).fetchone()
            if row is None:
                return False
            at = row[0]
        raise Refusal("INVALID_ARGUMENT", "This stack is joined too deep to join again")

    def _clear_archive_new(self, db, actor, message, through, *, receipt_actor=None, snoozed_cards=None):
        """Read this actor's visible dossier through the observed boundary.

        Called only after all placement, root, access and revision fences, within
        the command transaction. Reuse the delivery and mark owners so counts,
        wake eligibility and change records agree. No topic-wide read range,
        other reader, or later message is consumed. The receipt counts only
        messages in the same dossier in its reader's view.
        """
        receipt_actor = actor if receipt_actor is None else receipt_actor
        params = {"actor": actor, "root": message["id"], "through": through}
        eligible = (" m.seq<=:through AND m.author_id<>:actor AND NOT EXISTS ("
                    "SELECT 1 FROM message_removals r WHERE r.message_id=m.id AND r.kind='unsent')")
        if snoozed_cards is not None:
            # A timer acknowledges only the snoozed cards' deliveries.
            params["only"] = json.dumps(snoozed_cards)
            eligible += " AND m.id IN (SELECT value FROM json_each(:only))"
        roots = StackRoots(db, actor)
        receipt_roots = roots if receipt_actor == actor else StackRoots(db, receipt_actor)

        def reportable(row, member):
            return visible(row, receipt_actor) and receipt_roots.root(member) == message["id"]

        groups = unread_groups(db, actor, message["topic_id"])
        # The same group owner drives the page, New line and counts; correction,
        # request and answer notifications are not New and stay pending.
        params.update({"group%d" % n: group for n, group in enumerate(groups)})
        delivery = unread_delivery(":actor", human=human_reader(db, actor, {}), root=":root")
        pending = db.execute(MEMBERS + " SELECT d.*,m.author_id,m.private_to FROM members p JOIN messages m ON m.id=p.id "
                             "JOIN deliveries d ON d.message_id=m.id WHERE d.recipient_id=:actor "
                             "AND d.state='pending' AND d.group_id IN (" +
                             ",".join(":group%d" % n for n in range(len(groups))) + ") AND " + eligible + delivery,
                             params).fetchall() if groups else []
        deliveries = 0
        for row in pending:
            # An unsent ancestor can terminate today's canonical ancestry.
            if roots.root(row["message_id"]) != message["id"]:
                continue
            self._acknowledge(db, actor, row)
            deliveries += reportable(row, row["message_id"])
        if snoozed_cards is not None:
            # Even on those cards, a personal mark is a separate reminder.
            return {"through": through, "deliveries": deliveries, "marks": 0}
        marked = db.execute(MEMBERS + " SELECT m.id,m.topic_id,m.seq,m.author_id,m.private_to FROM members p JOIN messages m ON m.id=p.id "
                            "JOIN message_marks k ON k.message_id=m.id AND k.actor_id=:actor "
                            "WHERE k.revision%2=1 AND " + eligible, params).fetchall()
        marks = 0
        for row in marked:
            if roots.root(row["id"]) == message["id"] and self._clear_mark(db, actor, row) is not None:
                marks += reportable(row, row["id"])
        return {"through": through, "deliveries": deliveries, "marks": marks}

    def _command_stack_clear_new(self, db, actor, envelope):
        if self._actor_kind(db, actor) != "human" or "for_actor" in envelope:
            raise Refusal("FORBIDDEN", "Only a person can clear their own dossier's New marks")
        args = envelope["args"]
        if set(args) != {"through_message_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name the last observed message of this dossier")
        if not dossier_order.steady_order(db, actor)["enabled"]:
            raise Refusal("INVALID_ARGUMENT", "Enable One dossier at a time to clear a dossier's New marks")
        root, topic = self._acted_message(db, actor, envelope["target"])
        through, _ = self._acted_message(db, actor, {"message_id": args["through_message_id"]}, topic=topic)
        roots = StackRoots(db, actor)
        if roots.root(root["id"]) != root["id"] or roots.root(through["id"]) != root["id"]:
            raise Refusal("STACK_CHANGED", "Read the dossier again to clear its New marks")
        cleared = self._clear_archive_new(db, actor, root, through["seq"])
        return {"message_id": root["id"], "topic_id": topic["id"], "cleared_new": cleared}, []

    def _command_stack_archive_for(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if (set(target) != {"message_id", "reader_id"} or set(args) not in ({"request_id"}, {"request_id", "done"})
                or ("done" in args and args["done"] is not True)):
            raise Refusal("INVALID_ARGUMENT", "Name one dossier, the requesting reader and their request")
        reader = _identifier(target["reader_id"], "reader_id")
        request = _identifier(args["request_id"], "request_id")
        if self._actor_kind(db, actor) != "agent":
            raise Refusal("FORBIDDEN", "An agent records an archive at a reader’s request")
        source = self._source(db, actor, {"kind": "message", "id": request}, for_quote=True)
        if envelope["expected"]["request_revision"] != source["revision"]:
            raise Refusal("REVISION_CONFLICT", "The archive request changed; read it again")
        row = db.execute("SELECT m.topic_id,m.author_id,m.writer_id,m.private_to,m.addressees,m.seq,m.sent_ms,a.kind FROM messages m "
                         "JOIN actors a ON a.id=m.author_id WHERE m.id=?", (request,)).fetchone()
        from .removal import value as removal_value
        addressed = row["private_to"] == actor if row["private_to"] is not None else actor in json.loads(row["addressees"])
        if (source["withheld"] or row["kind"] != "human" or row["author_id"] != reader
                or row["writer_id"] is not None or row["sent_ms"] is None or removal_value(db, request)
                or self._withdrawal_value(db, request) or not addressed):
            raise Refusal("ARCHIVE_REQUEST_REQUIRED", "Use a current archive request from that reader addressed to this agent")

        root = _identifier(target["message_id"], "message_id")
        body, current_revision, edited_ms = current_words(db, request, plain=True)
        targets = _archive_request_targets(body, actor)
        message, topic = self._acted_message(db, actor, {"message_id": root})
        named = (root, None) in targets or (root, topic["id"]) in targets
        if not named and (topic["id"] != row["topic_id"] or message["seq"] >= row["seq"]):
            raise Refusal("ARCHIVE_REQUEST_REQUIRED", "The request must name this dossier or follow it in the same topic")
        self._acted_message(db, reader, {"message_id": root})
        if any(StackRoots(db, each).root(root) != root for each in (actor, reader)):
            raise Refusal("STACK_CHANGED", "This is no longer the first message of the requested dossier")
        if (self._act_value(db, root, "trash", reader) or {}).get("trashed"):
            raise Refusal("ARCHIVE_UNAVAILABLE", "The requested dossier is in the reader’s Trash")
        if db.execute("SELECT 1 FROM message_acts WHERE message_id=? AND kind='aside' AND owner=? "
                      "AND json_extract(value,'$.request.id')=? LIMIT 1", (root, reader, request)).fetchone():
            raise Refusal("ARCHIVE_REQUEST_USED", "This request was already used for this dossier")
        # Only an explicit name can carry its own edit boundary. A topic
        # request always stops at the original send, including after edits.
        grant_revision, request_seq, request_act, grant_ms, legacy_edit = _archive_grant(
            db, request, current_revision if named else 1, edited_ms, row, actor, root, topic["id"])
        latest = db.execute("SELECT id,at_ms,revision FROM message_acts WHERE message_id=? AND kind='aside' AND owner=? "
                            "ORDER BY revision DESC LIMIT 1", (root, reader)).fetchone()
        # Without a recorded act boundary, a tie cannot prove the reader decided before the grant.
        if latest and (latest["id"] > request_act if request_act is not None else latest["at_ms"] >= grant_ms):
            raise Refusal("ARCHIVE_REQUEST_STALE", "The reader changed this archive after the request")
        through, saw_root = db.execute(
            MEMBERS + " SELECT max(m.seq), max(m.id=:root) FROM members p JOIN messages m ON m.id=p.id"
            " WHERE (m.seq<=:request_seq OR m.sent_ms<:legacy_edit)"
            " AND (m.private_to IS NULL OR m.author_id=:agent OR m.private_to=:agent)",
            {"root": root, "actor": reader, "request_seq": request_seq, "legacy_edit": legacy_edit, "agent": actor},
        ).fetchone()
        if not saw_root:
            raise Refusal("ARCHIVE_REQUEST_REQUIRED", "The archive request must follow the dossier")
        revision = (latest["revision"] if latest else 0) + 1
        proof = {"id": request, "revision": current_revision, "authorized_revision": grant_revision, "quote": body, "agent_id": actor}
        cleared_new = self._clear_archive_new(db, reader, message, through, receipt_actor=actor)
        value = {"through": through, "request": proof}
        if args.get("done"):
            value["done"] = {"manual": True, "operation_id": envelope["operation_id"]}
        version = self._record_act(db, "aside", message, reader, actor, value, revision, tell=False)
        self._change(db, "actor", reader, "acts", topic["id"], version)
        self._change(db, "actor", reader, "waiting", topic["id"], version)
        result = {"message_id": root, "topic_id": topic["id"], "reader_id": reader, "archived_by": actor,
                  "through": through, "aside_revision": revision, "acts_version": version, "cleared_new": cleared_new}
        return result, [{"kind": "acts", "id": topic["id"], "version": version}]

    def _command_stack_act(self, db, actor, envelope):
        kind, expected_name = KINDS[envelope["kind"]]
        message, topic = self._acted_message(db, actor, envelope["target"])
        args = envelope["args"]
        value = _value(kind, args)
        if kind == "aside" and (value.get("done") or "undo_done" in args):
            if (self._act_value(db, message["id"], "trash", actor) or {}).get("trashed"):
                raise Refusal("REVISION_CONFLICT", "The dossier moved to Trash")
        # Dossier acts name its canonical first message as this reader's Core finds it.
        if kind in ("aside", "name", "level", "trash") and StackRoots(db, actor).root(message["id"]) != message["id"]:
            raise Refusal("STACK_CHANGED", "This is not the first message of its dossier now; read it again")
        through = args.get("through") if kind in ("aside", "trash") else None
        if through is not None and through > _seen_seq(db, actor, message["topic_id"]):
            raise Refusal("INVALID_ARGUMENT", "The observed sequence is ahead of this topic")
        personal = kind in PERSONAL
        if not personal:
            # A reached, archived or completed outcome's topics are kept to read: its stacks keep their names and joins.
            closed = self._closed(db, topic["workspace_id"])
            if closed is not None and closed["how"] == "reached":
                raise Refusal("OUTCOME_REACHED", "This outcome was reached; its topics are kept to read.")
            if closed is not None:
                raise self._closed_refusal(db, actor, topic["workspace_id"], closed)
        if kind == "join" and value["into"] is not None:
            into = db.execute("SELECT id,topic_id,author_id,private_to FROM messages WHERE id=?", (value["into"],)).fetchone()
            from .removal import unsent
            if into is None or not visible(into, actor) or into["topic_id"] != message["topic_id"] or unsent(db, into['id']):
                raise Refusal("INVALID_ARGUMENT", "A stack joins another stack in its own topic")
            if into["id"] == message["id"] or self._join_loop(db, message, into["id"]):
                raise Refusal("INVALID_ARGUMENT", "A stack cannot join a stack inside itself")
        owner = actor if personal else ""
        if kind == "trash":
            # Fetch both fields together so stamping the receipt costs no extra statement.
            latest = db.execute("SELECT revision,value FROM message_acts WHERE message_id=? AND kind='trash' "
                                "AND owner=? ORDER BY revision DESC LIMIT 1", (message["id"], owner)).fetchone()
            current = latest["revision"] if latest else 0
        else:
            current = self._act_revision(db, message["id"], kind, owner)
        if envelope["expected"][expected_name] != current:
            raise Refusal("REVISION_CONFLICT", "This changed since it was read; nothing was changed", {expected_name: current})
        if value.get("minted"):
            namer, why = dossier_namer(db, message["id"])
            if namer != actor:
                code, words = NOT_THE_NAMER[why]
                raise Refusal(code, words % namer if "%s" in words else words)
        if kind == "trash":
            prior = json.loads(latest["value"]) if latest else NONE[kind]
        else:
            prior = self._act_value(db, message["id"], kind, owner) or NONE[kind]
        if kind == "level":
            # Normalize legacy rows before comparing. Only a revision-checked
            # write may inherit the other field from the current act.
            prior = {**NONE[kind], **prior}
            value = {**prior, **value}
        done_undo_request = None
        if kind == "aside":
            prior = dict(prior)
            if value.get("done"):
                value, done_undo_request = _manual_done(prior, through, envelope["operation_id"])
            undo_request = prior.pop("done_undo_request", None)
            order_after = prior.pop("order_after", None)
            hide_undo = prior.pop("hide_undo", None)
            current_place = "place_revision" in envelope["expected"]
            undo_done = args.get("undo_done")
            if current_place and (through is not None or value.get("key") is None or undo_done):
                raise Refusal("INVALID_ARGUMENT", "Confirm a place revision only when bringing a dossier back at its current rank")
            if undo_done and (prior.get("done") or {}).get("operation_id") != undo_done:
                raise Refusal("REVISION_CONFLICT", "The dossier is no longer marked done by this action")
            if undo_done and undo_request and through == undo_request["through"]:
                value["request"] = undo_request["request"]
            if "key" in value or undo_done:
                current_order = dossier_order.rank(db, actor, message["topic_id"], message["id"])
                boundary = prior["through"]
                if current_place:
                    # Explicit Bring back keeps the rank the Dock just read.
                    # A legacy positional Undo keeps the original archive fence.
                    place_revision = self._act_revision(db, message["id"], "place", actor)
                    moved = (boundary is None or envelope["expected"]["place_revision"] != place_revision
                             or current_order["key"] != value["key"])
                else:
                    moved = order_after is not None and current_order != order_after
                if not moved and boundary is not None and current_order["tie"] > boundary:
                    # A retained rank can name a reply that has since been unsent or split out.
                    trashed = self._act_value(db, message["id"], "trash", actor) or {}
                    _, latest_reply = _position_dossier(db, actor, message["id"],
                                                       {"aside": boundary, **trashed}, StackRoots(db, actor), {})
                    moved = latest_reply is not None and latest_reply > boundary
                if moved:
                    raise Refusal("REVISION_CONFLICT", "The dossier order changed after this archive action")
        result = {"message_id": message["id"], "topic_id": message["topic_id"], "seq": message["seq"]}
        if kind == "aside" and args.get("clear_new") is True or kind == "trash" and through is not None:
            result["cleared_new"] = self._clear_archive_new(db, actor, message, through)
            if kind == "trash":
                result["through"] = through
        same = prior == value
        if kind == "place":
            root = StackRoots(db, actor).root(message["id"])
            order = dossier_order.rank(db, actor, message["topic_id"], root)
            same = same and order["key"] == (order["entry_key"] if value["key"] is None else value["key"])
        if kind == "aside" and "key" in value:
            same = same and dossier_order.rank(db, actor, message["topic_id"], message["id"])["key"] == value["key"]
        if same:
            return dict(result, **value, **{expected_name: current, "changed": False}), []
        if kind == "trash":
            # The write advances this sequence once. Replays retain the original stamp.
            result["trash_commit_seq"] = self._commit_seq(db) + 1
        revision = current + 1
        # The newest act in the topic its reader had heard of before this one: a page that read the topic's places at
        # that act or later knows that only its own act came since (docs/reply-stacks.md, item 426).
        before = _seen_acts(db, actor, message["topic_id"])
        recorded = dict(value, done_undo_request=done_undo_request) if done_undo_request else value
        if kind == "level" and value["view"] is None:
            # Retain the historical on-disk shape for level-only choices.
            recorded = {"level": value["level"]}
        update_order = not (kind == "aside" and "undo_done" in args)
        if kind == "aside" and update_order:
            mid, topic_id = message["id"], message["topic_id"]
            if through is None and prior.get("keep"):
                recorded = dict(value, hide_undo={
                    "through": prior["through"], "order": dossier_order.rank(db, actor, topic_id, mid),
                })
            elif (hide_undo and value.get("keep") and through == hide_undo["through"]
                  and value.get("key") == hide_undo["order"]["key"]):
                # A matching Undo restores the entry position as well as an
                # explicit placement. The revision and order fences above still apply.
                dossier_order.restore_rank(db, actor, topic_id, mid, hide_undo["order"])
                update_order = False
        track_audience = False
        if kind == "join":
            from . import dossier_wakes
            track_audience = message["private_to"] is None and dossier_wakes.enabled(db, topic["workspace_id"])
            if track_audience:
                former_root = dossier_wakes.public_root(db, message["id"])
        version = self._record_act(db, kind, message, owner, actor, recorded, revision, order=update_order)
        affected = [{"kind": "acts", "id": message["topic_id"], "version": version}]
        if track_audience:
            current_root = dossier_wakes.public_root(db, message["id"])
            if current_root != former_root:
                dossier_wakes.refresh_public_dossiers(db, topic["workspace_id"], former_root, current_root, message["id"])
                affected.append({"kind": "topic", "id": topic["id"], "version": self._touch_topic(db, topic)})
        if kind in ("join", "trash"):
            self._refresh_dossier_tags(db, [message["id"]], actor=actor if kind == "trash" else None, version=version)
        if kind == "aside" and (value.get("done") or {}).get("operation_id") == envelope["operation_id"]:
            result.update(self._wiki_dossier_marked_done(db, actor, topic, message, value["done"]))
        return dict(result, **value, **{expected_name: revision, "changed": True, "acts_version": version, "acts_before": before}), affected

    def _brought_back(self, db, actor, message):
        """Find the retained aside and its next revision for a visible unread edit.
        None for a dossier this reader has not moved.
        """
        root = StackRoots(db, actor).root(message["id"])
        if (self._act_value(db, root, "aside", actor) or NONE["aside"])["through"] is None:
            return None
        return {"root": db.execute("SELECT id,topic_id,seq FROM messages WHERE id=?", (root,)).fetchone(),
                "aside_revision": self._act_revision(db, root, "aside", actor) + 1}

    def _record_act(self, db, kind, message, owner, actor, value, revision, tell=True, order=True, *, at_ms=None):
        """Records an act as its next row and tells who hears of it: a personal act its reader, a shared one
        everyone who reads the message. Returns the row's id, the version the change is announced at. tell: False
        leaves the telling to the caller, which records several rows and tells once, at the last."""
        if kind == "aside":
            root, topic = message["id"], message["topic_id"]
            if order and value["through"] is None:
                dossier_order.returning(db, actor, topic, root, value.get("key"))
            elif order and "key" in value:
                trashed = self._act_value(db, root, "trash", actor) or {}
                _, others = _position_dossier(db, actor, root, {"aside": value["through"], **trashed}, None, {})
                if others is not None and others > value["through"]:
                    dossier_order.returning(db, actor, topic, root, value["key"])
            # An archive boundary and its order can change independently.
            # Bind positional Undo to the actual rank left by this act.
            value = {**value, "order_after": dossier_order.rank(db, owner, topic, root)}
        if kind == "join":
            affected_waits = self._cover_wait_roots(db, [message["id"]])
        version = db.execute("INSERT INTO message_acts(kind,message_id,topic_id,seq,owner,actor_id,value,at_ms,revision) VALUES (?,?,?,?,?,?,?,?,?)",
                             (kind, message["id"], message["topic_id"], message["seq"], owner, actor,
                              json.dumps(value, separators=(",", ":"), ensure_ascii=False),
                              _now_ms() if at_ms is None else at_ms, revision)).lastrowid
        if kind == "cover":
            self._index_cover_wait(db, message, value)
        if kind == "join":
            affected_waits.update(self._cover_wait_roots(db, [message["id"]]))
            self._refresh_cover_wait_roots(db, affected_waits)
        if kind == "place":
            dossier_order.placed(db, actor, message, value)
        if not tell:
            return version
        for reader in [actor] if owner else self._message_readers(db, message, actor):
            self._change(db, "actor", reader, "acts", message["topic_id"], version)
            if kind in ("aside", "trash", "join"):
                self._change(db, "actor", reader, "waiting", message["topic_id"], version)
        return version

    def _command_message_fold_through(self, db, actor, envelope):
        """Option with a swipe right (item 472): the named message and every message before it in its dossier
        fold for the reader, whether or not their page has loaded them, each as their own message.fold would (a
        new row at its next revision), in one transaction, and the reader alone is told, once. A starred message
        and one already folded stay as they are; the messages after it, and everyone else's folds, are untouched.
        Fenced on the named message's fold revision, as its own fold is. `folds` names each message it folded and
        the fold revision that left it at, so ⌘Z can unfold each."""
        message, _ = self._acted_message(db, actor, envelope["target"])
        if envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Name one message: it folds with every message before it in its dossier")
        current = self._act_revision(db, message["id"], "fold", actor)
        if envelope["expected"]["fold_revision"] != current:
            raise Refusal("REVISION_CONFLICT", "This changed since it was read; nothing was changed", {"fold_revision": current})
        run = _dossier_through(db, actor, StackRoots(db, actor).root(message["id"]), message)
        acts = current_acts(db, actor, [each["id"] for each in run])
        folds, version = [], None
        for each in run:
            now = acts.get(each["id"], EMPTY)
            if now["starred"] or now["folded"]:
                continue
            version = self._record_act(db, "fold", each, actor, actor, {"folded": True}, now["fold_revision"] + 1, tell=False)
            folds.append({"message_id": each["id"], "fold_revision": now["fold_revision"] + 1})
        mine = next((each for each in folds if each["message_id"] == message["id"]), None)
        result = {"message_id": message["id"], "topic_id": message["topic_id"], "seq": message["seq"], "folds": folds,
                  "folded": bool(mine) or acts.get(message["id"], EMPTY)["folded"], "fold_revision": mine["fold_revision"] if mine else current,
                  "changed": bool(folds)}
        if version is None:
            return result, []
        self._change(db, "actor", actor, "acts", message["topic_id"], version)
        return dict(result, acts_version=version), [{"kind": "acts", "id": message["topic_id"], "version": version}]

    _command_message_star = _command_message_deal = _command_message_fold = _command_stack_place = _command_stack_name = _command_stack_join = _command_stack_aside = _command_stack_level = _command_stack_act

    def _view_stack_positions(self, db, actor, args):
        topic = self._topic(db, actor, args.get("topic_id"))
        ids = args.get("message_ids")
        if not isinstance(ids, list) or not 1 <= len(ids) <= 100 or any(not isinstance(mid, str) for mid in ids):
            raise Refusal("INVALID_ARGUMENT", "Name one to 100 message ids")
        # The named topic has already passed _topic. Resolve visible IDs
        # together, retaining the first refusal in request order, including
        # the distinction between a readable other topic and a hidden one.
        distinct = list(dict.fromkeys(ids))
        admitted = {row["id"]: row for row in db.execute(
            "SELECT m.id,m.topic_id FROM json_each(:ids) r CROSS JOIN messages m ON m.id=r.value "
            "WHERE m.topic_id=:topic AND " + VISIBLE,
            {"ids": json.dumps(distinct), "topic": topic["id"], "actor": actor})}
        rows = []
        for mid in distinct:
            row = admitted.get(_identifier(mid, "message_id"))
            if row is None:
                self._acted_message(db, actor, {"message_id": mid})
                raise Refusal("INVALID_ARGUMENT", "Messages must be in the named topic")
            rows.append(row)
        found = stack_positions(db, actor, rows)
        cover_values.payload_images(db, actor, (position.get("cover") for position in found.values()))
        # The scoped Reader lookup must distinguish an unnamed root with replies
        # from a singleton. Seek only its indexed reply/join edges, once per root;
        # EXISTS stops at the first other visible member (never unrelated history).
        roots = list(dict.fromkeys(position["root_id"] for position in found.values()))
        membership = db.execute(
            "SELECT r.value,EXISTS(" + dossier_members("SELECT r.value") +
            " SELECT 1 FROM members WHERE id<>r.value) FROM json_each(:roots) r",
            {"roots": json.dumps(roots), "actor": actor})
        others = {root: bool(has_other) for root, has_other in membership}
        for position in found.values():
            root = position["root_id"]
            position["has_other_messages"] = others[root]
        from .dossier_positions import pack_positions
        items = [{"message_id": row["id"], "stack_position": found[row["id"]]} for row in rows]
        if args.get("reading") and self._actor_kind(db, actor) == "human":
            # The feed already reads positions after shared acts. Carry New's
            # facts on the same answer, using the roots just resolved.
            groups = unread_groups(db, actor, topic["id"])
            reading = {row["id"]: (bool(row["for_reader"]), bool(row["pending"])) for row in db.execute(
                "SELECT m.id," + sent_to_person(":actor", root="p.value", creator=":creator") + " AS for_reader,"
                " EXISTS (SELECT 1 FROM deliveries d INDEXED BY ordinary_message_delivery "
                "WHERE d.message_id=m.id AND d.recipient_id=:actor AND d.answer_id IS NULL "
                "AND d.state='pending' AND d.group_id IN (SELECT value FROM json_each(:groups))) AS pending "
                "FROM json_each(:roots) p JOIN messages m ON m.id=p.key",
                {"actor": actor, "creator": topic["creator_id"], "groups": json.dumps(groups),
                 "roots": json.dumps({mid: pos["root_id"] for mid, pos in found.items()})})}
            for item in items:
                for_reader, pending = reading[item["message_id"]]
                item.update(for_reader=for_reader, unread=for_reader and pending)
        return pack_positions({"instance_id": self.instance_id, "topic_id": topic["id"],
                               "items": items}, args)

    def _view_stack_namer(self, db, actor, args):
        """Who names the dossier a message is in (item 479), for an agent about to mint its name: the dossier's first
        message, its name, its name revision and its namer. The eligible first responder also gets the birth fences."""
        message, topic = self._acted_message(db, actor, {"message_id": args.get("message_id")})
        root = StackRoots(db, actor).root(message["id"])
        acts = current_acts(db, actor, [root]).get(root, EMPTY)
        namer, why = dossier_namer(db, root)
        result = {"instance_id": self.instance_id, "message_id": message["id"], "topic_id": message["topic_id"], "root_id": root,
                  "name": acts["name"], "name_revision": acts["name_revision"], "namer": namer, "why": why}
        if (message["id"] != root and message["author_id"] == actor and message["reply_to"]
                and message["private_to"] is None and self._closed(db, topic["workspace_id"]) is None
                and first_public_agent_reply(db, root) == message["id"]
                and "reply_id" not in (self._act_value(db, root, "cover", "") or {}).get("birth", {})):
            result["birth_it"] = {"root_id": root, "reply_id": message["id"], "name_revision": acts["name_revision"],
                                  "cover_revision": acts["cover_revision"], "can_name": namer == actor}
            if args.get("include_examples"):
                result["birth_it"]["examples"] = self._birth_examples(db, actor, topic["workspace_id"], root)
        return result

    def _name_it(self, db, recipient, message_id):
        """{root_id, name_revision} when message_id, a reply on the record, lands in a dossier nobody has named and
        recipient, an agent, names it (item 479): its delivery carries it, so the notice and the inbox tell the namer
        to mint the name. None otherwise, and for the dossier's first message itself, whose replies say it."""
        root = StackRoots(db, recipient).root(message_id)
        if root == message_id or dossier_namer(db, root, replied=True)[0] != recipient:
            return None
        # Unnamed, the name has no act, so its revision is 0.
        return {"root_id": root, "name_revision": 0}

    @staticmethod
    def _picture_opening(db, message, reader):
        """A dossier's opening picture stays open until the reader folds it (1206)."""
        if not any(attachment.get("inline") is True and not media_removal.details(db, attachment["id"])
                   for attachment in json.loads(message["attachments"])):
            return False
        return StackRoots(db, reader)._parent(message["id"]) is None

    def _fold_answered(self, db, actor, message_id):
        """A person who replies to a message (its reply_to names it) has dealt with it: it
        folds for them, as their own message.fold would, in the same transaction as the reply, so
        every page, device and the CLI agree (item 377). Their fold only. A starred message never folds this way,
        one already folded stays, an agent's reply folds nothing, and a message read only because it was
        sent to them by name (no topic they read) has no acts. Returns what it affected."""
        if self._actor(db, actor)["kind"] != "human":
            return []
        message = db.execute("SELECT id,topic_id,seq,author_id,private_to,attachments FROM messages WHERE id=?", (message_id,)).fetchone()
        if not (message and visible(message, actor)):
            return []
        try:
            self._topic(db, actor, message["topic_id"])
        except Refusal:
            return []
        if (self._act_value(db, message_id, "star", actor) or NONE["star"])["starred"]:
            return []
        if (self._act_value(db, message_id, "fold", actor) or NONE["fold"])["folded"]:
            return []
        if self._picture_opening(db, message, actor):
            return []
        version = self._record_act(db, "fold", message, actor, actor, {"folded": True}, self._act_revision(db, message_id, "fold", actor) + 1)
        return [{"kind": "acts", "id": message["topic_id"], "version": version}]

    def _fold_author_answered(self, db, actor, message_id):
        """An agent answer folds an eligible person's message for its author (955).

        The agent remains attributed; the personal act is announced only to
        its owner. Any prior fold choice, including manual Unfold, wins.
        """
        if self._actor(db, actor)['kind'] != 'agent':
            return []
        message = db.execute("SELECT m.id,m.topic_id,m.seq,m.author_id,m.private_to,m.attachments,a.kind AS author_kind,a.enabled "
                             "FROM messages m JOIN actors a ON a.id=m.author_id WHERE m.id=?", (message_id,)).fetchone()
        if not message or message['author_kind'] != 'human' or not message['enabled'] or message['private_to'] is not None:
            return []
        owner = message['author_id']
        try:
            topic = self._topic(db, owner, message['topic_id'])
        except Refusal:
            return []
        if topic['kind'] != 'topic' or self._act_value(db, message_id, 'fold', owner) is not None:
            return []
        if (self._act_value(db, message_id, 'star', owner) or NONE['star'])['starred']:
            return []
        note = db.execute("SELECT payload FROM notes WHERE actor_id=? AND source_key=?", (owner, message_key(message_id))).fetchone()
        if note and json.loads(note['payload']).get('body', '').strip():
            return []
        if self._picture_opening(db, message, owner):
            return []
        version = self._record_act(db, 'fold', message, owner, actor, {'folded': True}, 1, tell=False)
        self._change(db, 'actor', owner, 'acts', message['topic_id'], version)
        return [{'kind': 'acts', 'id': message['topic_id'], 'version': version}]

    def _view_message_acts(self, db, actor, args):
        """Read visible acts by message ID, by exact version, or newest first on messages with acts.
        `version` is the newest act the reader hears of."""
        topic = self._topic(db, actor, args.get("topic_id"))
        if "message_ids" in args:
            from .message_edit import plain
            ids = args["message_ids"]
            if (set(args) - {"topic_id", "message_ids"} or not isinstance(ids, list)
                    or not 1 <= len(ids) <= LIMITS["page_max"]
                    or len({_identifier(mid, "message_id") for mid in ids}) != len(ids)):
                raise Refusal("INVALID_ARGUMENT", "Name one to 100 distinct message IDs and the topic alone")
            # Seek by ID even for scattered originals. The tag clock survives
            # removal of a reader's last tag, which must send an explicit [].
            rows = db.execute(
                "SELECT m.id,m.seq,g.act_version FROM json_each(:ids) requested "
                "CROSS JOIN messages m ON m.id=requested.value "
                "LEFT JOIN target_tags g INDEXED BY target_tags_act_owner "
                "ON g.target_kind='dossier' AND g.target_id=m.id AND g.topic_id=:topic "
                "AND g.actor_id=:actor AND g.act_version IS NOT NULL "
                "AND EXISTS (SELECT 1 FROM actors WHERE id=:actor AND kind='human') "
                "WHERE m.topic_id=:topic AND " + VISIBLE,
                {"topic": topic["id"], "actor": actor, "ids": json.dumps(ids)}).fetchall()
            found, version = _page_acts(db, actor, topic["id"], rows)
            items = []
            for row in rows:
                acts = found.get(row["id"], dict(EMPTY))
                if row["act_version"] is not None:
                    acts.setdefault("tags", [])
                items.append({"message_id": row["id"], "seq": row["seq"], "acts": acts})
            answer = {"instance_id": self.instance_id, "topic_id": topic["id"],
                      "version": version, "items": items}
            if len(_json(plain(answer)).encode("utf-8")) > LIMITS["summary_utf8_bytes"]:
                raise Refusal("VIEW_TOO_LARGE", "The named acts cannot fit in one bounded response")
            return answer
        if "versions" in args:
            versions = args["versions"]
            if (set(args) - {"topic_id", "versions"} or type(versions) is not list or not 1 <= len(versions) <= 50
                    or any(type(version) is not int or not 1 <= version <= 9223372036854775807 for version in versions)):
                raise Refusal("INVALID_ARGUMENT", "Name one to 50 exact act versions")
            rows = db.execute(
                "SELECT a.id AS version,a.message_id,a.seq,a.kind FROM json_each(:versions) requested "
                "CROSS JOIN message_acts a ON a.id=requested.value JOIN messages m ON m.id=a.message_id "
                "WHERE a.topic_id=:topic AND a.owner IN ('',:actor) AND " + VISIBLE + " ORDER BY a.id",
                {"topic": topic["id"], "actor": actor, "versions": json.dumps(list(dict.fromkeys(versions)))})
            return {"instance_id": self.instance_id, "topic_id": topic["id"], "items": [dict(row) for row in rows]}
        limit = _page_size(args)
        cursor = args.get("cursor", 9223372036854775807)
        if isinstance(cursor, bool) or not isinstance(cursor, int) or cursor < 0:
            raise Refusal("INVALID_ARGUMENT", "Invalid cursor")
        params = {"topic": topic["id"], "cursor": cursor, "actor": actor, "limit": limit + 1}
        # Seek the next eligible message below each sequence, skipping
        # all earlier edits of the message already selected. The cursor is
        # exclusive and the extra row still decides whether there is more.
        rows = db.execute(
            "WITH RECURSIVE page(id,seq) AS (SELECT NULL,:cursor UNION ALL "
            " SELECT hit.message_id,hit.seq FROM page p CROSS JOIN message_acts hit ON hit.id=("
            " SELECT a.id FROM message_acts a INDEXED BY topic_acts CROSS JOIN messages m ON m.id=a.message_id "
            " WHERE a.topic_id=:topic AND a.seq<p.seq AND a.owner IN ('',:actor) AND " + VISIBLE +
            " ORDER BY a.seq DESC LIMIT 1) LIMIT :limit+1) SELECT id,seq FROM page WHERE id IS NOT NULL ORDER BY seq DESC",
            params).fetchall()
        tagged = db.execute("SELECT g.target_seq AS seq,g.target_id AS id "
                            "FROM target_tags g INDEXED BY target_tags_topic_acts CROSS JOIN messages m ON m.id=g.target_id "
                            "WHERE g.target_kind='dossier' AND g.act_version IS NOT NULL AND g.topic_id=:topic AND g.actor_id=:actor "
                            "AND EXISTS (SELECT 1 FROM actors WHERE id=:actor AND kind='human') "
                            "AND g.target_seq<:cursor AND " + VISIBLE + " ORDER BY g.target_seq DESC LIMIT :limit",
                            params).fetchall()
        tagged_ids = {row["id"] for row in tagged}
        if tagged:
            rows = sorted({row["id"]: row for row in (*rows, *tagged)}.values(),
                          key=lambda row: row["seq"], reverse=True)[:limit+1]
        found, version = _page_acts(db, actor, topic["id"], rows[:limit])
        for mid in tagged_ids & {row["id"] for row in rows[:limit]}:
            found.setdefault(mid, dict(EMPTY)).setdefault("tags", [])
        def item(row):
            return {"message_id": row["id"], "seq": row["seq"], "acts": found.get(row["id"], dict(EMPTY))}

        # Usually the whole page fits. Measure it once instead of encoding
        # every prefix. Each row is larger than any cursor it displaces.
        from .message_edit import plain
        answer = {"instance_id": self.instance_id, "topic_id": topic["id"], "version": version}
        page = dict(answer, items=[item(row) for row in rows[:limit]],
                    next_cursor=rows[limit - 1]["seq"] if len(rows) > limit else None)
        if len(_json(plain(page)).encode("utf-8")) <= LIMITS["summary_utf8_bytes"]:
            return page
        return _bounded_page(answer, rows, limit, item, "seq")

    def _view_dossier_archive(self, db, actor, args):
        from .archive_projection import archive_page
        topic = self._topic(db, actor, args.get("topic_id"))
        page = archive_page(db, actor, topic["id"], self.instance_id, args, keep_starred=True)
        if args.get("cursor") is None and self._actor_kind(db, actor) == "human":
            page["tag_folds"] = self._topic_tag_folds(db, actor, topic)
        return page

    def _view_dossier_trash(self, db, actor, args):
        from .archive_projection import dossier_unread
        from .removal import value as removal_value

        topic = self._topic(db, actor, args.get("topic_id"))
        if "message_ids" in args:
            return self._trash_unread(db, actor, topic["id"], args)
        limit = _page_size(args)
        cursor = args.get("cursor", 9223372036854775807)
        if type(cursor) is not int or not 0 < cursor <= 9223372036854775807:
            raise Refusal("INVALID_ARGUMENT", "Invalid Trash cursor")
        # Seek this reader's Trash acts in the topic. Limit the candidates
        # before checking for restores, removed roots or changed ancestry.
        budget = limit * 4
        candidates = db.execute(
            "SELECT a.id AS trash_id,a.message_id,a.revision," + dossier_excerpt_sql() + " AS excerpt,"
            "coalesce(json_extract(n.value,'$.name'),'') AS name,"
            "coalesce(json_extract(s.value,'$.starred'),0) AS starred,coalesce(s.revision,0) AS star_revision,"
            "(a.revision=(SELECT max(b.revision) FROM message_acts b "
            "WHERE b.message_id=a.message_id AND b.owner=a.owner AND b.kind='trash') AND " + VISIBLE + ") AS eligible "
            "FROM message_acts a INDEXED BY reader_trash_recent JOIN messages m ON m.id=a.message_id "
            "LEFT JOIN message_acts n ON n.id=(SELECT id FROM message_acts "
            "WHERE message_id=a.message_id AND kind='name' AND owner='' ORDER BY revision DESC LIMIT 1) "
            "LEFT JOIN message_acts s ON s.id=(SELECT id FROM message_acts "
            "WHERE message_id=a.message_id AND kind='star' AND owner=:actor ORDER BY revision DESC LIMIT 1) "
            "WHERE a.owner=:actor AND a.topic_id=:topic AND a.kind='trash' AND json_extract(a.value,'$.trashed')=1 "
            "AND a.id<:cursor ORDER BY a.id DESC LIMIT :limit",
            {"actor": actor, "topic": topic["id"], "cursor": cursor, "limit": budget + 1}).fetchall()
        roots = StackRoots(db, actor)
        current = [row for row in candidates[:budget]
                   if row["eligible"] and roots.root(row["message_id"]) == row["message_id"]]
        groups = json.dumps(unread_groups(db, actor, topic["id"]))
        page = _bounded_page({"instance_id": self.instance_id, "topic_id": topic["id"]}, current, limit,
                             lambda row: {"message_id": row["message_id"], "trash_id": row["trash_id"],
                                          "trash_revision": row["revision"], "name": row["name"],
                                          "excerpt": row["excerpt"], "withheld": withheld(row["message_id"]),
                                          "removal": removal_value(db, row["message_id"]),
                                          "unread": dossier_unread(db, actor, row["message_id"], groups),
                                          "starred": bool(row["starred"]), "star_revision": row["star_revision"]}, "trash_id")
        if page["next_cursor"] is None and len(candidates) > budget:
            page["next_cursor"] = candidates[budget - 1]["trash_id"]
        return page

    def _trash_unread(self, db, actor, topic, args):
        from .archive_projection import dossier_unread

        ids = args["message_ids"]
        if "cursor" in args or "limit" in args or not isinstance(ids, list) or not 1 <= len(ids) <= 24:
            raise Refusal("INVALID_ARGUMENT", "Name up to 24 trashed dossiers without a cursor or limit")
        ids = list(dict.fromkeys(_identifier(mid, "message id") for mid in ids))
        # Seek the reader's current act for each displayed root. The fold's
        # previous page boundaries may have shifted since those rows loaded.
        candidates = db.execute(
            "SELECT m.id FROM json_each(:ids) p CROSS JOIN messages m ON m.id=p.value "
            "JOIN message_acts a ON a.id=(SELECT id FROM message_acts "
            "WHERE message_id=m.id AND owner=:actor AND kind='trash' ORDER BY revision DESC LIMIT 1) "
            "WHERE m.topic_id=:topic AND a.topic_id=:topic AND json_extract(a.value,'$.trashed')=1 AND " + VISIBLE,
            {"ids": json.dumps(ids), "actor": actor, "topic": topic}).fetchall()
        roots = StackRoots(db, actor)
        groups = json.dumps(unread_groups(db, actor, topic))
        items = [{"message_id": mid, "unread": dossier_unread(db, actor, mid, groups)}
                 for (mid,) in candidates if not withheld(mid) and roots.root(mid) == mid]
        return {"instance_id": self.instance_id, "topic_id": topic, "items": items}

    def _view_dossier_oldest_unread(self, db, actor, args):
        topic = self._topic(db, actor, args.get("topic_id"))
        root = _identifier(args.get("root_id"), "root_id")
        message = self._message_access(db, actor, root)
        roots = StackRoots(db, actor)
        if message["topic_id"] != topic["id"] or roots.root(root) != root:
            raise Refusal("INVALID_ARGUMENT", "Name the first message of a dossier in this topic")
        unread = dossier_unread_for_roots(db, actor, topic["id"], roots, {root})[root]["oldest_unread"]
        return {"instance_id": self.instance_id, "topic_id": topic["id"], "root_id": root, "oldest_unread": unread}

    def _view_jump_today(self, db, actor, args):
        from .desktop_jump import today
        return today(self, db, actor, args)

    def _view_stars(self, db, actor, args):
        """The reader's starred messages, wherever they can still read them, the newest star first, paged by star."""
        jump = args.get("jump", False)
        if type(jump) is not bool or (jump and "topic_id" in args):
            raise Refusal("INVALID_ARGUMENT", "Use jump on the cross-topic list of stars")
        topic = self._topic(db, actor, args["topic_id"]) if "topic_id" in args else None
        limit = _page_size(args)
        cursor = args.get("cursor", 9223372036854775807)
        if isinstance(cursor, bool) or not isinstance(cursor, int) or cursor < 0:
            raise Refusal("INVALID_ARGUMENT", "Invalid cursor")
        rows = db.execute(
            "SELECT a.id AS star,a.at_ms AS starred_ms,a.revision,m.id,m.topic_id,m.seq,m.author_id,m.sent_ms," + words("m", chars=160) + " AS excerpt,"
            "t.title AS topic_title,t.kind AS topic_kind,t.workspace_id FROM message_acts a INDEXED BY " + ("topic_acts " if topic else "reader_stars ") +
            "JOIN messages m ON m.id=a.message_id JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
            "WHERE " + ("a.topic_id=:topic AND " if topic else "") + "a.owner=:actor AND a.kind='star' AND a.id<:cursor AND json_extract(a.value,'$.starred')=1 "
            "AND a.revision=(SELECT max(b.revision) FROM message_acts b WHERE b.message_id=a.message_id AND b.kind='star' AND b.owner=a.owner) "
            "AND (m.private_to IS NULL OR m.author_id=:actor OR m.private_to=:actor) AND NOT EXISTS (SELECT 1 FROM message_removals removal WHERE removal.message_id=m.id AND removal.kind='unsent') AND " + READABLE +
            " ORDER BY a.id DESC LIMIT :limit", {"actor": actor, "topic": topic["id"] if topic else None, "cursor": cursor, "limit": limit + 1}).fetchall()
        from .removal import value
        dossiers, labels = {}, {}
        if jump:
            from .desktop_jump import dossier_labels
            labels = dossier_labels(self, db, actor, [row["id"] for row in rows[:limit] if not withheld(row["id"])])
        if topic:
            roots = StackRoots(db, actor)
            page_roots = {}
            for row in rows[:limit]:
                root = roots.root(row["id"])
                page_roots[row["id"]] = root
            # Only the name is shown. Read distinct roots together without projecting
            # linked items or cover section times for each starred dossier.
            acts = current_acts(db, actor, page_roots.values(), source_items=False, section_times=False)
            openings = {}
            for message_id, root in page_roots.items():
                if root not in dossiers:
                    first = db.execute("SELECT m.id,m.attachments,m.author_id,m.sent_ms," + wordless_sql() + " AS wordless,"
                                       + OWN_WITHDRAWN_ASK + " AS own_withdrawn," + words("m", chars=1024) +
                                       " AS preview FROM messages m WHERE m.id=:root", {"root": root, "actor": actor}).fetchone()
                    name = acts.get(root, {}).get("name")
                    hidden, removal = withheld(root), value(db, root)
                    attachments = [] if hidden else json.loads(first["attachments"])
                    dossiers[root] = {"id": root, "name": name["text"] if name else "", "body": first["preview"], "removal": removal,
                                      "withheld": hidden, "attachments": [{"name": a.get("name", "a file")} for a in attachments]}
                    if first["own_withdrawn"]:
                        dossiers[root]["own_withdrawn"] = True
                    elif attachments and first["wordless"] and not (name or removal):
                        openings[root] = (first, attachments)
                dossiers[message_id] = dossiers[root]
            titles = AttachmentTitles(db, (attachments for _, attachments in openings.values()))
            for root, (first, attachments) in openings.items():
                dossier = dossiers[root]
                dossier.update(titles.fields(topic["workspace_id"], first["author_id"], first["sent_ms"], attachments))
                dossier["attachments"] = [{"name": a.get("name", "a file")} for a in titles.available(attachments)]
            unread = dossier_unread_for_roots(db, actor, topic["id"], roots, {dossier["id"] for dossier in dossiers.values()})
            for dossier in dossiers.values():
                dossier.update(unread[dossier["id"]])
        return _bounded_page({"instance_id": self.instance_id}, rows, limit, lambda row: dict({
            "message_id": row["id"], "topic_id": row["topic_id"], "seq": row["seq"], "author_id": row["author_id"],
            "sent_ms": row["sent_ms"], "excerpt": row["excerpt"], "withheld": withheld(row["id"]), "topic_title": row["topic_title"],
            "conversation": row["topic_kind"] == "conversation", "workspace_id": row["workspace_id"],
            "starred_ms": row["starred_ms"], "star_revision": row["revision"], "star": row["star"], "removal": value(db, row['id'])},
            **({"dossier": dossiers[row["id"]]} if topic else labels.get(row["id"], {}))), "star")
