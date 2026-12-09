from __future__ import annotations

"""Reader-filtered source-item rows. No stored cover text or attributed acts.

Source/change keys select candidates before their visible ancestry is checked;
unlinked message history is not enumerated. Pipeline member/entry rows are the transactionally settled record view;
there is no whole-pipeline fact replay on a card read.
"""

import json
import re
from urllib.parse import parse_qsl

# Bounded-write default:32 source keys + one topic key, then the existing bulk clock.
SOURCE_KEYS_PER_READER_TOPIC = 32
_MASKED_LITERAL = "\x00"
_WAIT_ITEM = re.compile(
    r"(?<![\w.*~`/:#=\-\u2010-\u2013\u2015\x00])"
    r"(?P<emphasis>\*{1,3}|_{1,3})?item:(?P<number>[1-9][0-9]*)"
    r"(?(emphasis)(?P=emphasis))(?![\w*~`/=\-\u2010-\u2013\u2015\x00]|[.,][0-9]|:\S)"
)
# Bare addresses stop at the same characters as STOPS in web/links.mjs.
_CODE_SPAN = r"(?P<ticks>`+)(?!`)(?P<code>.*?(?<!`)(?P=ticks)(?!`))?"
_ANGLE_URL = r"<(?i:https?)://[^<>\x00]+>"
_WAIT_LITERAL = re.compile(
    r"(?P<url>" + _ANGLE_URL + r"""|(?i:https?)://[^\s`<>"'“”‘’…\x00]+)|\\[\\`]|""" + _CODE_SPAN
)
_LINK_LABEL_MARK = re.compile(r"\\[\\`\[\]]|[\[\]]|" + _CODE_SPAN)
_AUTHORED_URL_START = re.compile(r"(?i:https?)://")
_MARKDOWN_ESCAPE = r"\\([!-/:-@\[-`{-~])"
_ANGLE_TARGET = re.compile(r"<((?:" + _MARKDOWN_ESCAPE + r"|\\(?![!-/:-@\[-`{-~])|[^<>\\\r\n\x00])+)>\)")
_AUTHORED_URL_BOUNDARY = re.compile(_MARKDOWN_ESCAPE + r"|[()\s]")
_LOCAL_TARGET = re.compile(r"/|~|file:", re.I)
# Query destinations accepted by writtenLink in web/links.mjs and parseRoute in
# web/topic-navigation.mjs. Local destinations also require angle brackets.
_QUERY_FIELDS = {frozenset(fields.split()) for fields in (
    "", "topic", "topic message", "topic message land", "topic at", "topic page", "topic page revision",
    "workspace", "workspace page", "workspace page revision", "workspace person",
    "conversation", "pipeline", "pipeline item", "image message", "cards", "cards view", "cards write",
    "cards write view", "cards card", "cards view card",
)}

from .outcome_rules import stage_name
from .pipeline import SECTION_WORDS

SOURCE_COVER_SCHEMA = [
    "CREATE INDEX source_cover_changes ON changes(scope_kind,scope_id,resource_kind,resource_id,seq)",
    "CREATE INDEX source_cover_items ON pipeline_item_sources(message_id, workspace_id, number) WHERE message_id IS NOT NULL",
    "CREATE INDEX source_cover_topics ON pipeline_item_sources(workspace_id, message_id) WHERE message_id IS NOT NULL",
    "CREATE TABLE source_cover_releases (item INTEGER NOT NULL, release INTEGER NOT NULL REFERENCES releases(number), PRIMARY KEY(item,release))",
    "INSERT INTO source_cover_releases SELECT j.value,r.number FROM releases r,json_each(r.items) j",
    "CREATE TRIGGER source_cover_release_insert AFTER INSERT ON releases BEGIN "
    "INSERT INTO source_cover_releases SELECT j.value,NEW.number FROM json_each(NEW.items) j; END",
]


def _state(db, item):
    workspace, number = item['workspace_id'], item['number']
    piece = db.execute("SELECT p.id,p.kind FROM pipeline_piece_members m JOIN pipeline_pieces p ON p.id=m.piece_id "
                       "WHERE m.workspace_id=? AND m.number=? AND m.left_ms IS NULL", (workspace, number)).fetchone()
    # _settle keeps a shipped/finished item in its piece. A record may also
    # ship an item that never had a piece, so releases must be checked first.
    release = db.execute("SELECT release FROM source_cover_releases WHERE item=? ORDER BY release DESC LIMIT 1", (number,)).fetchone() if item['ships_in_releases'] else None
    if release:
        return 'Live · release %d' % release[0], piece['id'] if piece else None, True
    done = item['finished_note'] or db.execute(
        "SELECT 1 FROM pipeline_piece_members m JOIN pipeline_stage_entries e ON e.piece_id=m.piece_id "
        "WHERE m.workspace_id=? AND m.number=? AND e.left_outcome='done' LIMIT 1", (workspace, number)).fetchone()
    if done:
        return 'Done', piece['id'] if piece else None, True
    if piece:
        entry = db.execute("SELECT e.*,s.name,s.rounds FROM pipeline_stage_entries e JOIN pipeline_stages s "
                           "ON s.workspace_id=e.workspace_id AND s.stage_id=e.stage_id "
                           "WHERE e.piece_id=? AND e.left_ms IS NULL", (piece['id'],)).fetchone()
        if entry:
            name = stage_name(entry['name'], entry['rounds'], entry['round'])
            # Release membership, not the old combined piece's Wait, owns it.
            return name, piece['id'], False
    words = json.loads(item['section_words']).get(item['section'], SECTION_WORDS.get(item['section'], 'Dropped'))
    if item['section'] == 'candidates' and item['candidate_group']:
        words += ' · ' + item['candidate_group']
    event = db.execute("SELECT payload FROM pipeline_events WHERE workspace_id=? AND number=? AND kind='moved' "
                       "ORDER BY seq DESC LIMIT 1", (workspace, number)).fetchone()
    moved = json.loads(event[0]) if event else {}
    last_end = db.execute("SELECT e.left_note FROM pipeline_piece_members m JOIN pipeline_stage_entries e ON e.piece_id=m.piece_id "
                          "WHERE m.workspace_id=? AND m.number=? ORDER BY e.seq DESC LIMIT 1", (workspace, number)).fetchone()
    if moved.get('set_aside') or moved.get('set_aside_stays') or (last_end and last_end[0].startswith('Set aside: ')):
        words += ' · set aside'
    return words, None, False


def _topic(db, root):
    # root is already admitted by the caller; this lookup returns no content.
    return db.execute("SELECT topic_id FROM messages WHERE id=?", (root,)).fetchone()[0]


def _source_rows(db, actor, topic):
    from .whispers import VISIBLE
    return db.execute(
        "SELECT s.workspace_id,s.number,s.message_id,s.added_ms,"
        "(w.owner_id=:actor OR EXISTS (SELECT 1 FROM workspace_members wm "
        "WHERE wm.workspace_id=w.id AND wm.actor_id=:actor)) AS admitted "
        "FROM messages m INDEXED BY topic_messages "
        "CROSS JOIN pipeline_item_sources s INDEXED BY source_cover_items ON s.message_id=m.id "
        "CROSS JOIN workspaces w ON w.id=s.workspace_id "
        "WHERE m.topic_id=:topic AND s.message_id IS NOT NULL AND " + VISIBLE +
        " ORDER BY s.workspace_id,s.number,s.position", {'actor': actor, 'topic': topic})


def _sources(db, actor, root, admitted=False):
    from .stacks import StackRoots
    roots = StackRoots(db, actor)
    for row in _source_rows(db, actor, _topic(db, root)):
        if (not admitted or row['admitted']) and roots.root(row['message_id']) == root:
            yield row


def sources_by_root(db, actor, topic, requested, roots):
    """Group visible links for the reader's requested roots in this snapshot.

    An empty list means the reader sees links to the dossier and cannot
    read any of their destination workspaces.
    A missing key means the reader sees no link to that dossier.
    """
    grouped = {}
    rows = _source_rows(db, actor, topic).fetchall()
    roots.prefetch(row["message_id"] for row in rows)
    for row in rows:
        root = roots.root(row['message_id'])
        if root in requested:
            relations = grouped.setdefault(root, [])
            if row['admitted']:
                relations.append(row)
    return grouped


def preview_releases(db, actor, requested, roots):
    """Find the first verified shipment for {topic: {root: pending payload}}."""
    if not requested:
        return {}
    from .whispers import VISIBLE

    payloads = {root: payload for group in requested.values() for root, payload in group.items()}
    by_message = {}
    for root, payload in payloads.items():
        by_message.setdefault(payload["message_id"], []).append(root)

    pipeline = db.execute(
        "SELECT p.workspace_id FROM pipelines p JOIN workspaces w ON w.id=p.workspace_id "
        "WHERE p.ships_in_releases=1 AND (w.owner_id=:actor OR EXISTS(SELECT 1 FROM workspace_members wm "
        "WHERE wm.workspace_id=w.id AND wm.actor_id=:actor))", {"actor": actor}).fetchone()
    if pipeline is None:
        return {}
    workspace = pipeline["workspace_id"]
    params = {"workspace": workspace, "actor": actor, "topics": json.dumps(list(requested)),
              "payloads": json.dumps(list(by_message))}
    # Include unshipped items when deciding whether a dossier has a unique
    # source. Looking only at shipped rows would make the first shipment win.
    rows = db.execute(
        "SELECT m.id,m.topic_id,s.number FROM messages m INDEXED BY topic_messages "
        "CROSS JOIN pipeline_item_sources s INDEXED BY source_cover_items ON s.message_id=m.id "
        "WHERE m.topic_id IN (SELECT value FROM json_each(:topics)) AND s.workspace_id=:workspace "
        "AND s.message_id IS NOT NULL AND " + VISIBLE,
        params).fetchall()
    roots.prefetch(row["id"] for row in rows)
    linked, direct = {}, {}
    for row in rows:
        for root in by_message.get(row["id"], ()):
            direct.setdefault(root, set()).add(row["number"])
        root = roots.root(row["id"])
        if root in requested[row["topic_id"]]:
            linked.setdefault(root, set()).add(row["number"])

    subjects = db.execute(
        "SELECT s.message_id,s.ref FROM json_each(:payloads) candidate "
        "CROSS JOIN message_subjects s ON s.message_id=candidate.value AND s.kind='item' "
        "JOIN messages m ON m.id=s.message_id WHERE s.workspace_id=:workspace "
        "AND m.topic_id IN (SELECT value FROM json_each(:topics)) AND " + VISIBLE,
        params)
    for subject in subjects:
        for root in by_message[subject["message_id"]]:
            direct.setdefault(root, set()).add(int(subject["ref"]))

    matches = []
    for root, payload in payloads.items():
        numbers = direct.get(root)
        if numbers is None:
            numbers = linked.get(root, ())
            if len(numbers) != 1:
                continue
        matches.append(dict(root=root, message=payload["message_id"], kind=payload["kind"], numbers=sorted(numbers)))
    if not matches:
        return {}

    # A section write or wait change keeps the payload's original delivery
    # revision. All of the keys here are scoped to this root and payload.
    rows = db.execute(
        "WITH matching AS (SELECT json_extract(value,'$.root') AS root,json_extract(value,'$.numbers') AS numbers,"
        "(SELECT min(a.at_ms) FROM message_acts a INDEXED BY cover_payloads "
        "WHERE a.kind='cover' AND a.owner='' AND a.message_id=json_extract(request.value,'$.root') "
        "AND json_extract(a.value,'$.payload.message_id')=json_extract(request.value,'$.message') "
        "AND json_extract(a.value,'$.payload.kind')=json_extract(request.value,'$.kind')) AS delivered "
        "FROM json_each(:matches) request) "
        "SELECT matching.root,s.item,s.release FROM matching CROSS JOIN json_each(matching.numbers) item "
        "CROSS JOIN source_cover_releases s ON s.item=item.value JOIN releases r ON r.number=s.release "
        "WHERE r.deployed_ms>=matching.delivered ORDER BY s.release,s.item", {"matches": json.dumps(matches)})
    shipped = {}
    for row in rows:
        shipped.setdefault(row["root"], {"how": "release", "release": row["release"],
                                         "workspace_id": workspace, "item": row["item"]})
    return shipped


def archive_releases(db, actor, topic, after, roots):
    """First verified deployment after each archive with an admitted item source."""
    if not after or not db.execute("SELECT 1 FROM releases WHERE source='deploy' AND deployed_ms>? LIMIT 1",
                                  (min(after.values()),)).fetchone():
        return {}
    matches = [
        [root, row["workspace_id"], row["number"], after[root], row["added_ms"]]
        for root, rows in sources_by_root(db, actor, topic, after, roots).items()
        for row in rows
    ]
    if not matches:
        return {}
    rows = db.execute(
        "WITH matching AS (SELECT json_extract(value,'$[0]') AS root,"
        " json_extract(value,'$[1]') AS workspace,json_extract(value,'$[2]') AS item,"
        " json_extract(value,'$[3]') AS archived,json_extract(value,'$[4]') AS sourced FROM json_each(?))"
        " SELECT matching.root,matching.item,r.number AS release,r.recorded_ms FROM matching"
        " CROSS JOIN pipelines p ON p.workspace_id=matching.workspace AND p.ships_in_releases=1"
        " CROSS JOIN source_cover_releases s ON s.item=matching.item"
        " JOIN releases r ON r.number=s.release AND r.source='deploy'"
        " AND r.deployed_ms>matching.archived AND r.deployed_ms>=matching.sourced"
        " ORDER BY r.number,matching.item", (json.dumps(matches),))
    found = {}
    for row in rows:
        found.setdefault(row["root"], (row["recorded_ms"], {"item": row["item"], "release": row["release"]}))
    return found


def release_destination(db, actor, done):
    # A typed release card is preferred when the reader can open its message.
    # Older verified records can still be reached through the numbered item.
    from .contract import READABLE
    from .message_edit import withheld
    from .release_cards import PREFIX, identity_key
    from .removal import ACTIVE
    from .whispers import VISIBLE

    row = db.execute(
        "SELECT m.id,m.topic_id FROM metadata k JOIN messages m ON m.id=json_extract(k.value,'$') "
        "JOIN metadata card ON card.key=:message_prefix||m.id "
        "JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
        "WHERE k.key=:key AND json_extract(card.value,'$.deployed_ms') IS NOT NULL "
        "AND " + ACTIVE + " AND " + VISIBLE + " AND " + READABLE,
        {"actor": actor, "key": identity_key(done["workspace_id"], done["release"]),
         "message_prefix": PREFIX + "message:"}).fetchone()
    if row is None or withheld(row["id"]):
        return done
    return dict(done, message_id=row["id"], topic_id=row["topic_id"])


def _written_target(target, *, angled=False):
    target = re.sub(_MARKDOWN_ESCAPE, r"\1", target)
    if _AUTHORED_URL_START.match(target) or (angled and _LOCAL_TARGET.match(target)):
        return True
    if not target.startswith("?"):
        return False
    parts = parse_qsl(target[1:].partition("#")[0], keep_blank_values=True)
    fields = dict(parts)
    if len(fields) != len(parts) or frozenset(fields) not in _QUERY_FIELDS:
        return False
    if any(not 0 < len(value) <= 200 or any(ord(char) < 32 for char in value) for value in fields.values()):
        return False
    return (fields.get("land", "only") in {"only", "dossier", "waiting"} and
            fields.get("at", "unread") == "unread" and
            fields.get("write", "new") == "new" and
            fields.get("view", "cards") in {"text", "cards"} and
            ("card" not in fields or
             (fields.get("view") != "text" and re.fullmatch(r"c-[0-9a-f]{32}", fields["card"]) is not None)) and
            re.fullmatch(r"[1-9][0-9]{0,8}", fields.get("item", "1")) is not None and
            re.fullmatch(r"[1-9][0-9]{0,17}", fields.get("revision", "1")) is not None)


def _authored_target_end(text, start):
    """A Markdown link's parenthesized address can hold quotes and balanced parentheses."""
    if text[start:start + 1] == "<":
        angled = _ANGLE_TARGET.match(text, start)
        if angled and _written_target(angled[1], angled=True):
            return angled.end()
        return None
    if not (_AUTHORED_URL_START.match(text, start) or text[start:start + 1] == "?"):
        return None
    depth = 1
    for boundary in _AUTHORED_URL_BOUNDARY.finditer(text, start):
        word = boundary[0]
        if word.isspace():
            break
        if word == "(":
            depth += 1
        elif word == ")":
            depth -= 1
            if depth == 0:
                return boundary.end() if _written_target(text[start:boundary.start()]) else None
    return None


def _mask_authored_targets(text):
    # Pair nonempty, unescaped link labels before reading bare URLs in the surrounding words.
    labels, words = [], []
    at = written = last_link_end = 0
    while mark := _LINK_LABEL_MARK.search(text, at):
        at = mark.end()
        if mark[0] == "[":
            labels.append(mark.start())
        elif mark[0] == "]" and labels:
            label = labels.pop()
            if label < last_link_end or mark.start() == label + 1 or text[at:at + 1] != "(":
                continue
            start = at + 1
            end = _authored_target_end(text, start)
            if end is not None:
                words.extend((text[written:start], _MASKED_LITERAL))
                at = written = last_link_end = end
    words.append(text[written:])
    return "".join(words)


def wait_reference(text):
    # Keep a marker where literal text appeared so adjacent words do not gain a boundary.
    words = _WAIT_LITERAL.sub(lambda span: _MASKED_LITERAL if span["url"] or span["code"] else span[0],
                              _mask_authored_targets(text))
    references = [match["number"] for match in _WAIT_ITEM.finditer(words)]
    return references[0] if len(references) == 1 else None


def _project_wait(wait, met_items):
    return dict(wait, met=True) if met_items.get(wait_reference(wait["text"])) else wait


def project(db, actor, root, cover, *, relations=None):
    if relations is None:
        relations = _sources(db, actor, root, admitted=True)
    grouped = {}
    for source in relations:
        grouped.setdefault((source['workspace_id'], source['number']), []).append(source['message_id'])
    rows, met_items = [], {}
    waiting = cover["waiting"] if cover else ()
    for (workspace, number), sources in grouped.items():
        item = db.execute("SELECT i.workspace_id,i.number,i.title,i.section,i.candidate_group,i.finished_note,p.ships_in_releases,p.section_words FROM pipeline_items i JOIN pipelines p "
                          "ON p.workspace_id=i.workspace_id WHERE i.workspace_id=? AND i.number=?", (workspace, number)).fetchone()
        state, piece, terminal = _state(db, item)
        if waiting:
            reference = str(number)
            # An unqualified number cannot choose between two readable outcomes.
            met_items[reference] = terminal and reference not in met_items
        rows.append({'workspace_id': workspace, 'number': number, 'title': ' '.join(item['title'].split()),
                     'state': state, 'piece_id': piece, 'sources': list(dict.fromkeys(sources))})
    if not rows:
        return cover
    if cover is None:
        owner = db.execute("SELECT w.owner_id FROM messages m JOIN topics t ON t.id=m.topic_id "
                           "JOIN workspaces w ON w.id=t.workspace_id WHERE m.id=?", (root,)).fetchone()[0]
        cover = {'stands': None, 'waiting': [], 'payload': None, 'by': None, 'at_ms': None, 'owner': owner}
    result = dict(cover, items=rows)
    if any(met_items.values()):
        result["waiting"] = [_project_wait(wait, met_items) for wait in waiting]
    return result


def has_sources(db, actor, root):
    """Existence follows source keys, without walking unlinked dossier history."""
    return next(_sources(db, actor, root), None) is not None


def _bulk_key(actor, topic):
    return 'source_cover_bulk:' + json.dumps([actor, topic], separators=(',', ':'))


def bulk_sequence(db, actor, topic):
    row = db.execute('SELECT value FROM metadata WHERE key=?', (_bulk_key(actor, topic),)).fetchone()
    return int(row[0]) if row else 0


def _sequence_rows(db, actor, topic):
    from .whispers import VISIBLE
    # Historical keys remain candidates after their source relation is removed.
    # Scope precedes message lookup; no other actor's opaque clock is admitted.
    return db.execute("SELECT c.resource_id,max(c.seq) AS seq FROM changes c INDEXED BY source_cover_changes "
                      "CROSS JOIN messages m ON m.id=c.resource_id WHERE c.scope_kind='actor' AND c.scope_id=:actor "
                      "AND c.resource_kind='source_cover_read' AND m.topic_id=:topic AND " + VISIBLE +
                      " GROUP BY c.resource_id", {'actor': actor, 'topic': topic})


def source_sequences_by_root(db, actor, topic, sources, roots):
    """Newest reader-scoped change for each root that still has a visible link."""
    newest = {}
    if sources:
        for row in _sequence_rows(db, actor, topic):
            root = roots.root(row['resource_id'])
            if root in sources:
                newest[root] = max(newest.get(root, 0), row['seq'])
    return newest


def read_sequence(db, actor, root):
    """Newest admitted item/access change on this dossier's visible members."""
    from .stacks import StackRoots
    roots = StackRoots(db, actor)
    return source_sequences_by_root(db, actor, _topic(db, root), {root}, roots).get(root, 0)


def notify(store, db, workspace, record, access_reader=None, source_messages=None, *, release_subjects=False):
    """Opaque source-topic invalidation, in the record's own transaction.

    Item/piece changes seek their sources; configuration seeks that outcome's
    sources. Never write a message act pretending an agent posted the state.
    """
    values = [workspace]
    clause = ''
    if isinstance(record, int):
        clause = ' AND s.number=?'
        values.append(record)
    elif isinstance(record, str) and record.startswith('p-'):
        clause = ' AND s.number IN (SELECT number FROM pipeline_piece_members WHERE piece_id=?)'
        values.append(record)
    if source_messages is not None:
        messages = list(dict.fromkeys(source_messages))
        if not messages:
            return
    bulk = record in ('configured', 'stages', 'access') or access_reader is not None
    columns = 'min(m.id) AS id,m.topic_id,m.author_id,m.private_to' if bulk else 'DISTINCT m.id,m.topic_id,m.author_id,m.private_to'
    if source_messages is not None:
        # Drive from the bounded incoming IDs. EXISTS stops at the first link,
        # even when historical duplicate source relations are numerous.
        query = ("SELECT " + columns + " FROM messages m WHERE m.id IN (" + ','.join('?' for _ in messages) + ") "
                 "AND EXISTS(SELECT 1 FROM pipeline_item_sources s INDEXED BY source_cover_items "
                 "WHERE s.message_id=m.id AND s.workspace_id=? AND s.message_id IS NOT NULL" + clause + ")")
        values = messages + values
    else:
        query = ("SELECT " + columns + " FROM pipeline_item_sources s JOIN messages m ON m.id=s.message_id "
                 "WHERE s.workspace_id=? AND s.message_id IS NOT NULL" + clause)
    if bulk:
        key_query = (query.replace("SELECT " + columns, "SELECT DISTINCT m.id", 1) +
                     " AND EXISTS (SELECT 1 FROM cover_waiting c WHERE c.topic_id=m.topic_id)")
        query += " GROUP BY m.topic_id,m.author_id,m.private_to"
    rows = db.execute(query, values).fetchall()
    if release_subjects:
        # An item subject can settle a preview in a different topic from
        # every recorded source. Shipping mode changes can reopen that wait.
        subject_key = " AND s.ref=?" if isinstance(record, int) else ""
        rows += db.execute(
            "SELECT DISTINCT m.id,m.topic_id,m.author_id,m.private_to FROM message_subjects s INDEXED BY subject_ref "
            "JOIN messages m ON m.id=s.message_id WHERE s.workspace_id=? AND s.kind='item'" + subject_key +
            " AND EXISTS(SELECT 1 FROM message_acts a INDEXED BY cover_payloads "
            "WHERE a.kind='cover' AND a.owner='' AND json_extract(a.value,'$.payload.message_id')=+m.id "
            "AND json_extract(a.value,'$.payload.kind') IN ('preview','page') AND json_extract(a.value,'$.payload.done') IS NULL "
            "AND a.revision=(SELECT max(b.revision) FROM message_acts b WHERE b.message_id=a.message_id AND b.kind='cover' AND b.owner=''))",
            (workspace, str(record)) if subject_key else (workspace,)).fetchall()
    # Coalesced refresh notices can stand for more than one dossier. Use the
    # source keys before coalescing to update the counts of all affected roots.
    if rows:
        source_ids = [row["id"] for row in (db.execute(key_query, values) if bulk else rows)]
        store._refresh_cover_wait_roots(db, store._cover_wait_roots(db, source_ids, owner=access_reader))
    # The source alone never grants destination access. Membership changes
    # explicitly refresh the affected reader once, including on revocation.
    admitted = {row[0] for row in db.execute("SELECT owner_id FROM workspaces WHERE id=? UNION "
                                           "SELECT actor_id FROM workspace_members WHERE workspace_id=?", (workspace, workspace))}
    groups = {}
    for message in rows:
        for reader in store._message_readers(db, message, message['author_id']):
            if reader != access_reader and (access_reader is not None or reader not in admitted):
                continue
            key = (reader, message['topic_id'])
            groups.setdefault(key, set()).add(message['id'])
    heard = set(groups)
    for (reader, topic), group_messages in groups.items():
        grouped = bulk or (source_messages is not None and len(group_messages) > SOURCE_KEYS_PER_READER_TOPIC)
        if not grouped:
            for message in sorted(group_messages):
                store._change(db, 'actor', reader, 'source_cover_read', message, 1)
        # The same existing opaque topic clock covers a large added group;
        # no destination title, ID or state reaches a source-only reader.
        store._change(db, 'actor', reader, 'source_cover', topic, 1)
        if grouped:
            sequence = db.execute('SELECT last_insert_rowid()').fetchone()[0]
            db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                       (_bulk_key(reader, topic), str(sequence)))
    if bulk:
        # Public source messages can have different addressed-only readers.
        # Keep all of those recipients while sharing the topic/member lookup.
        addressed = db.execute("SELECT DISTINCT d.recipient_id,m.topic_id FROM pipeline_item_sources s "
                               "JOIN messages m ON m.id=s.message_id JOIN deliveries d ON d.message_id=m.id "
                               "JOIN delivery_reasons r ON r.delivery_id=d.id AND r.reason='addressed' "
                               "WHERE s.workspace_id=? AND m.private_to IS NULL", (workspace,)).fetchall()
        for reader, topic in addressed:
            if (reader, topic) in heard or (reader != access_reader and (access_reader is not None or reader not in admitted)):
                continue
            heard.add((reader, topic))
            store._change(db, 'actor', reader, 'source_cover', topic, 1)
            sequence = db.execute('SELECT last_insert_rowid()').fetchone()[0]
            db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                       (_bulk_key(reader, topic), str(sequence)))
