from __future__ import annotations

"""The signed-in reader's ordered pins and the summary shown above a topic feed."""

import json
from collections import Counter, defaultdict
from hashlib import sha256

from .contract import READABLE, Refusal, _bounded_page, _identifier, _json, _page_size
from .delivery import _now_ms
from .cover_refresh import shown_refresh
from .dossier_attachment_titles import IMAGE_TYPES
from .file_tags import FILE_AVAILABLE, FILE_CARRIER_VISIBLE
from .message_edit import edited, revision, words
from .notebook_cards import pin_excerpt
from .operation_records import NOT_RUN_NOTICE
from .stacks import ARCHIVE_RETURN, StackRoots, dossier_members, dossier_unread_for_roots, dossier_unread_rows
from .topic_preview import TABLE_WHITESPACE, opening
from .whispers import VISIBLE
from .wiki_photos import HERO_AVAILABLE
from .workspace_links import comparison_url, link_sequence, saved_link_groups

MAX_PINS = 50
MESSAGE_KINDS = {"dossier", "cover", "message"}
ATTACHMENT_KINDS = {"picture", "file"}
KINDS = MESSAGE_KINDS | ATTACHMENT_KINDS | {"page", "wiki_page", "link"}
# Even 50 pairs of 200 four-byte characters plus their fields fit.
MAX_BYTES = 96_000
PREFIX = "topic_pins.v1:"


def _key(actor, topic):
    return PREFIX + _json([actor, topic])


def _identity(pin):
    return pin["kind"], pin["id"], pin.get("attachment_id")


def _save_pins(db, key, pins):
    if pins:
        db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                   (key, _json(pins)))
    else:
        db.execute("DELETE FROM metadata WHERE key=?", (key,))


def _saved(db, key):
    row = db.execute("SELECT substr(CAST(value AS BLOB),1,?) FROM metadata WHERE key=?",
                     (MAX_BYTES + 1, key)).fetchone()
    if row is None:
        return []
    try:
        if len(row[0]) > MAX_BYTES:
            raise ValueError()
        pins = json.loads(row[0])
        if not isinstance(pins, list) or len(pins) > MAX_PINS:
            raise ValueError()
        identities = set()
        for pin in pins:
            if (not isinstance(pin, dict) or not isinstance(pin.get("kind"), str) or pin["kind"] not in KINDS
                    or type(pin.get("pinned_ms")) is not int or pin["pinned_ms"] < 0):
                raise ValueError()
            fields = {"kind", "id", "pinned_ms"}
            if pin["kind"] in ATTACHMENT_KINDS:
                fields.add("attachment_id")
                _identifier(pin.get("attachment_id"), "attachment_id")
                # Older pins have no baseline. They always show the chosen image.
                if pin["kind"] == "picture" and "image_count_at_pin" in pin:
                    fields.add("image_count_at_pin")
                    if type(pin["image_count_at_pin"]) is not int or pin["image_count_at_pin"] < 1:
                        raise ValueError()
            if set(pin) != fields:
                raise ValueError()
            _identifier(pin["id"], "pin target")
            if pin["kind"] == "link" and str(link_sequence(int(pin["id"]))) != pin["id"]:
                raise ValueError()
            identity = _identity(pin)
            if identity in identities:
                raise ValueError()
            identities.add(identity)
        return pins
    except (ValueError, TypeError, Refusal, RecursionError) as error:
        raise Refusal("PIN_STORE_INVALID", "The saved pins could not be read") from error


def _act_value(kind, owner):
    return ("(SELECT a.value FROM message_acts a WHERE a.message_id=m.id AND a.kind='"
            + kind + "' AND a.owner=" + owner + " ORDER BY a.revision DESC LIMIT 1)")


def _targets(db, actor, topic, ids, *, identity_only=False):
    """Look up pin targets and their own scope in a single indexed query."""
    if not ids:
        return {}
    fields = "m.id,m.topic_id" if identity_only else (
        "m.id,m.topic_id,m.author_id,r.kind AS removal,x.message_id IS NOT NULL AS withdrawn,"
        "m.author_id=:actor AS own,m.sent_ms," + edited() + " AS edited_ms,"
        "CASE WHEN m.topic_id=:topic AND r.kind IS NULL AND (x.message_id IS NULL OR m.author_id<>:actor) THEN "
        + words(chars=512, plain=True) + " END AS excerpt,"
        "CASE WHEN m.topic_id=:topic OR " + READABLE + " THEN t.title END AS destination,"
        "CASE WHEN m.topic_id=:topic OR " + READABLE + " THEN t.workspace_id END AS destination_workspace,"
        "actors.name AS author_name,"
        "(SELECT cw.actor_id FROM cover_writers cw JOIN actors writer ON writer.id=cw.actor_id "
        "WHERE cw.message_id=m.id AND writer.kind='agent') AS agent_writer,"
        "json_extract(" + _act_value("name", "''") + ",'$.name') AS name,"
        "json_extract(" + _act_value("trash", ":actor") + ",'$.trashed') AS trashed,"
        "json_extract(" + _act_value("aside", ":actor") + ",'$.through') AS through_seq")
    return {row["id"]: row for row in db.execute(
        "SELECT " + fields + " FROM json_each(:ids) wanted CROSS JOIN messages m ON m.id=wanted.value "
        "JOIN actors ON actors.id=m.author_id JOIN topics t ON t.id=m.topic_id "
        "JOIN workspaces w ON w.id=t.workspace_id LEFT JOIN message_removals r ON r.message_id=m.id "
        "LEFT JOIN message_withdrawals x ON x.message_id=m.id "
        "WHERE " + VISIBLE + " AND r.kind IS NOT 'unsent'",
        {"actor": actor, "topic": topic, "ids": _json(sorted(ids))})}


def _pin_title(source, kind):
    if source["removal"]:
        return "Retracted message"
    if kind == "message" and source["withdrawn"]:
        return "Withdrawn message"
    if kind != "message" and source["name"]:
        return source["name"]
    if source["withdrawn"] and source["own"]:
        return "Dossier"
    title = opening(source["excerpt"] or "", first_line=True)[0]
    return title or ("Message" if kind == "message" else "Untitled dossier")


def _rail_rows(db, actor, topic, pins, roots):
    from .conversation import _topic_display_title

    pins = [pin for pin in pins if pin["kind"] in ("message", "dossier")]
    tid = topic["id"]
    targets = _targets(db, actor, tid, {pin["id"] for pin in pins})
    local = {mid for mid, row in targets.items() if row["topic_id"] == tid and not row["trashed"]}
    if not local:
        return
    roots.prefetch(local, minimum=1)
    root_ids = {mid: roots.root(mid) for mid in local}
    targets.update(_targets(db, actor, tid, set(root_ids.values()) - targets.keys()))
    title = _topic_display_title(db, actor, topic)
    for pin in reversed(pins):
        mid = pin["id"]
        if mid not in local:
            continue
        root = root_ids[mid]
        source = targets.get(root)
        if source is None or source["topic_id"] != tid or source["trashed"]:
            continue
        item = dict(pin, topic_id=tid, topic_title=title, root_id=root)
        if pin["kind"] == "message":
            source = targets[mid]
            item["author_name"] = source["author_name"]
        yield dict(item, title=_pin_title(source, pin["kind"]))


def _attachments(db, actor, pins, *, keep_held=False):
    """Check the exact pins and collect verified pictures in message order in one pass."""
    targets = {_identity(p) for p in pins if p["kind"] in ATTACHMENT_KINDS}
    if not targets:
        return {}, {}
    ids = {mid for _, mid, _ in targets}
    # Editing temporarily hides a carrier in Files. Never evict it for that.
    visible = VISIBLE if keep_held else FILE_CARRIER_VISIBLE
    rows = db.execute(
        "SELECT m.id,i.id,f.value FROM json_each(:ids) wanted "
        "CROSS JOIN messages m ON m.id=wanted.value "
        "JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
        "CROSS JOIN json_each(m.attachments) f "
        "CROSS JOIN media_intents i ON i.id=json_extract(f.value,'$.id') "
        "JOIN message_file_carriers s ON s.media_id=i.id AND s.topic_id=m.topic_id AND s.message_id=m.id "
        "WHERE " + READABLE + " AND " + visible + " AND " + FILE_AVAILABLE +
        " AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id) "
        "AND NOT EXISTS (SELECT 1 FROM message_withdrawals x WHERE x.message_id=m.id) "
        "ORDER BY m.id,f.key",
        {"ids": _json(sorted(ids)), "actor": actor})
    attachments, pictures = {}, {}
    for mid, aid, raw in rows:
        file = json.loads(raw)
        if ("file", mid, aid) in targets:
            attachments["file", mid, aid] = file
        if file.get("inline") is True and file.get("content_type") in IMAGE_TYPES:
            pictures.setdefault(mid, {})[aid] = file
            if ("picture", mid, aid) in targets:
                attachments["picture", mid, aid] = file
    return attachments, pictures


def _attach_pin_refreshes(db, pins):
    targets = [
        (pin, (pin["id"], "message_refresh") if pin["kind"] == "message" else (pin["root_id"], "cover_refresh"))
        for pin in pins if pin["kind"] in MESSAGE_KINDS and not pin.get("moved")
    ]
    refreshes = _pin_refreshes(db, {key for _, key in targets})
    for pin, key in targets:
        pin.update(refreshes.get(key, {}))


def _pin_refreshes(db, targets):
    # The pin and its current root have already been admitted. Read one latest
    # act per target and preserve its revision even when timed words expire.
    if not targets:
        return {}
    rows = db.execute(
        "SELECT a.message_id,a.kind,a.value,a.revision FROM json_each(?) wanted CROSS JOIN message_acts a "
        "ON a.id=(SELECT b.id FROM message_acts b WHERE b.message_id=json_extract(wanted.value,'$[0]') "
        "AND b.kind=json_extract(wanted.value,'$[1]') AND b.owner='' ORDER BY b.revision DESC LIMIT 1)",
        (_json(sorted(targets)),))
    return {(mid, kind): {"refresh": shown_refresh(json.loads(value)), "refresh_revision": rev}
            for mid, kind, value, rev in rows}


def _picture_updates(db, ids):
    """Only the update controls for already admitted local images. Never fetch message bodies."""
    if not ids:
        return {}
    rows = db.execute(
        "SELECT m.id,m.author_id," + revision() + " AS revision,a.revision AS act_revision,a.value "
        "FROM json_each(?) wanted CROSS JOIN messages m ON m.id=wanted.value "
        "JOIN actors author ON author.id=m.author_id AND author.kind='agent' "
        "LEFT JOIN message_acts a ON a.message_id=m.id AND a.kind='message_refresh' AND a.owner='' "
        "AND a.revision=(SELECT max(b.revision) FROM message_acts b WHERE b.message_id=m.id "
        "AND b.kind='message_refresh' AND b.owner='') "
        "WHERE " + NOT_RUN_NOTICE.format(m="m"), (_json(sorted(ids)),))
    return {mid: dict(id=mid, author_id=author, author_kind="agent", revision=rev,
                      acts=dict(message_refresh=shown_refresh(json.loads(value)), message_refresh_revision=act_rev) if value else {})
            for mid, author, rev, act_rev, value in rows}


def _kept_ids(db, actor, ids):
    if not ids:
        return set()
    # A move or Trash may be reversible. Keep those identities even when the
    # destination is unreadable. Drop unsent messages and inaccessible whispers.
    return {row[0] for row in db.execute(
        "SELECT m.id FROM json_each(:ids) wanted CROSS JOIN messages m ON m.id=wanted.value "
        "LEFT JOIN message_removals r ON r.message_id=m.id WHERE r.kind IS NOT 'unsent' AND " + VISIBLE,
        {"actor": actor, "ids": _json(sorted(ids))})}


_PIN_MEMBERS = dossier_members(
    "SELECT json_extract(value,'$.id'),json_extract(value,'$.id'),json_extract(value,'$.through') "
    "FROM json_each(:branches)", carried=("branch", "through"))


def _reply_counts(db, actor, branches, unread):
    if not branches:
        return {}
    return {row["branch"]: row for row in db.execute(
        _PIN_MEMBERS +
        ", unread(id,amount) AS MATERIALIZED (SELECT key,value FROM json_each(:unread)) "
        "SELECT p.branch,count(CASE WHEN m.id<>p.branch AND r.kind IS NOT 'unsent' THEN 1 END) AS replies,"
        "max(CASE WHEN r.kind IS NOT 'unsent' THEN m.sent_ms END) AS last_ms,"
        "sum(CASE WHEN m.id<>p.branch AND r.kind IS NOT 'unsent' THEN coalesce(u.amount,0) ELSE 0 END) AS unread,"
        "max(CASE WHEN " + ARCHIVE_RETURN.replace(":through", "p.through")
        + " THEN 1 ELSE 0 END) AS reopened "
        "FROM members p CROSS JOIN messages m ON m.id=p.id "
        "LEFT JOIN unread u ON u.id=m.id LEFT JOIN message_removals r ON r.message_id=m.id GROUP BY p.branch",
        {"actor": actor, "branches": _json(branches), "unread": _json(unread)})}


def pin_change_page(store, db, actor, topic, rows, after, upper, limit):
    pins = _saved(db, _key(actor, topic))
    extra = _workspace_pin_changes(store, db, actor, topic, pins, after, upper, limit + 1)
    if extra:
        rows = sorted(rows + extra, key=lambda row: row["seq"])[:limit + 1]
    return rows, _affected_pins(store, db, actor, topic, rows[:limit], pins)


def _workspace_pin_changes(store, db, actor, topic, pins, after, upper, limit):
    """Merge one bounded outcome range into the reader's opt-in pin window.

    Deleted pages can still be restored. Match the saved identities, never
    the visible tiles. Keep the raw positions for pagination, but expose only
    a topic signal, never an outcome resource ID or its revision.
    """
    pages = {p["id"] for p in pins if p["kind"] == "page"}
    wiki = {p["id"] for p in pins if p["kind"] == "wiki_page"}
    links = {p["id"] for p in pins if p["kind"] == "link"}
    if not (pages or wiki or links):
        return []
    try:
        workspace = store._pin_workspace(db, actor, store._pin_topic(db, actor, topic))
    except Refusal:
        return []
    if workspace is None:
        return []
    changes = db.execute(
        "SELECT seq,resource_kind,resource_id FROM changes WHERE scope_kind='workspace' AND scope_id=? "
        "AND seq>? AND seq<=? ORDER BY seq LIMIT ?", (workspace, after, upper, limit)).fetchall()
    # A newer sequence can be an alias for the saved URL. Only look up
    # the changed and saved identities, and only on a link change.
    changed = {ident for _, kind, ident in changes if kind == "workspace_link"}
    if links and changed - links:
        keys = {str(seq): comparison_url(url) for seq, url in db.execute(
            "SELECT l.seq,l.url FROM json_each(?) w CROSS JOIN workspace_links l ON l.seq=w.value "
            "WHERE l.workspace_id=?", (_json(list(links | changed)), workspace))}
        saved = {keys.get(ident) for ident in links} - {None}
        links.update(ident for ident in changed if keys.get(ident) in saved)
    rows = []
    for seq, kind, ident in changes:
        match = (kind == "memory" and ident in pages or kind == "workspace_link" and ident in links
                 or kind == "knowledge_page" and ident in wiki or kind == "knowledge_wiki" and wiki)
        rows.append(dict(seq=seq, resource_kind="pin_workspace", resource_id=topic if match else None, version=1))
    return rows


def _affected_pins(store, db, actor, topic, rows, pins):
    """Classify a bounded private change page without returning message or root IDs.

    Delivery keys are opaque and acknowledgements can be for off-page replies.
    Only the requesting reader's deliveries, marks and readable acts can match.
    An ordinary changes reader pays nothing for this projection.
    """
    hits = {}
    groups, deliveries, acts, sessions = {}, {}, {}, set()
    for row in rows:
        kind, ident, seq = row["resource_kind"], row["resource_id"], row["seq"]
        if not ident:
            continue
        if kind == "topic_pins":
            # Removing the last pin leaves no saved target to match.
            hits[seq] = ident == topic
        elif kind == "delivery":
            deliveries[seq] = ident
        elif kind == "acts" and ident == topic:
            acts[seq] = row["version"]
        elif kind in ("mark", "edit", "edit_session", "reaction", "withdrawal", "removal",
                      "question", "answered_in", "message_design"):
            groups[seq] = {ident}
            if kind == "edit_session":
                sessions.add(seq)
    # A single read-through can acknowledge an entire page of deliveries.
    # Resolve each group in one indexed query, preserving repeated keys.
    if deliveries:
        by_id = dict(db.execute(
            "SELECT d.id,d.message_id FROM json_each(?) wanted CROSS JOIN deliveries d ON d.id=wanted.value "
            "WHERE d.recipient_id=? AND d.topic_id=?", (_json(list(deliveries.values())), actor, topic)))
        groups.update((seq, {by_id.get(key)}) for seq, key in deliveries.items())
    if acts:
        # A batch (including Undo) writes consecutive personal acts and
        # announces just the last ID. Walk their primary keys back to the
        # preceding announcement for this reader and topic. A shared act
        # stands alone. Leave joins and reserved tag versions unclassified.
        for seq, mid in db.execute("""
            WITH RECURSIVE batch(seq, id, message_id, floor) AS (
                SELECT CAST(w.key AS INTEGER), a.id, a.message_id,
                       CASE WHEN a.owner=:actor THEN coalesce((
                           SELECT version FROM changes INDEXED BY source_cover_changes
                           WHERE scope_kind='actor' AND scope_id=:actor AND resource_kind='acts'
                             AND resource_id=:topic AND seq<CAST(w.key AS INTEGER)
                           ORDER BY seq DESC LIMIT 1), 0) ELSE a.id END
                  FROM json_each(:acts) w CROSS JOIN message_acts a ON a.id=w.value
                 WHERE a.topic_id=:topic AND a.owner IN ('',:actor) AND a.kind!='join'
                UNION ALL
                SELECT b.seq, a.id, a.message_id, b.floor
                  FROM batch b CROSS JOIN message_acts a ON a.id=b.id-1
                 WHERE a.id>b.floor AND a.owner=:actor AND a.topic_id=:topic
            ) SELECT seq, message_id FROM batch
            """, {"acts": _json(acts), "actor": actor, "topic": topic}):
            groups.setdefault(seq, set()).add(mid)
    ids = {mid for group in groups.values() for mid in group if mid is not None}
    hits.update((seq, False) for seq in groups)
    if not ids:
        return hits
    try:
        store._topic(db, actor, topic)
    except Refusal:
        return hits
    attachments = {p["id"] for p in pins if p["kind"] in ATTACHMENT_KINDS}
    saved = attachments | {p["id"] for p in pins if p["kind"] in MESSAGE_KINDS}
    if not saved:
        return hits
    targets = _targets(db, actor, topic, saved | ids, identity_only=True)
    local = {mid for mid, row in targets.items() if row["topic_id"] == topic}
    if not local & ids:
        return hits
    roots = StackRoots(db, actor)
    roots.prefetch(local)
    watched = {roots.root(mid) for mid in saved & local}
    # Opening an edit hides only its carrier, and closing it restores that
    # attachment even if the summary was empty while the edit was held.
    for seq, group in groups.items():
        hits[seq] = any(mid in local and (mid in attachments if seq in sessions else roots.root(mid) in watched)
                        for mid in group)
    return hits


def _pin_waits(items, waits, counts):
    for item in items:
        root = item["root_id"]
        kind = waits.get(root)
        item["waits"] = kind in ("questions", "to_accept")
        if item["waits"]:
            item["wait_counts"] = dict(questions=counts.get(root, 0), to_accept=int(kind == "to_accept"))


class TopicPins:
    def _pin_topic(self, db, actor, topic_id):
        if self._actor(db, actor)["kind"] != "human":
            raise Refusal("FORBIDDEN", "Only a signed-in person can keep topic pins")
        topic = self._topic(db, actor, topic_id)
        if topic["kind"] not in ("topic", "conversation"):
            raise Refusal("INVALID_ARGUMENT", "Pin from a topic or Conversation feed")
        return topic

    def _pin_workspace(self, db, actor, topic):
        # A topic-only guest can still read that topic's Notebook.
        try:
            return self._workspace(db, actor, topic["workspace_id"])["id"]
        except Refusal as error:
            if error.code != "FORBIDDEN":
                raise
            return None

    def _pin_wiki_pages(self, db, actor, topic, pins, *, summary=False):
        ids = [p["id"] for p in pins if p["kind"] == "wiki_page"]
        if not ids:
            return {}
        workspace = self._pin_workspace(db, actor, topic)
        if workspace is None:
            return {}
        # Eligibility never depends on a photo. Only the summary reads media.
        fields = "p.id AS page_id"
        joins = ""
        if summary:
            fields += """,substr(p.name,1,513) AS title,p.kind AS page_kind,p.topic_id AS page_topic_id,
                         r.item_id,r.revision,i.id,i.name,i.content_type,i.size_bytes,i.sha256,i.inline"""
            # _pin_topic admits only people. The workspace check above covers
            # Notes in this outcome alone, even if the linked item later moves.
            joins = f"""
                LEFT JOIN memory_items n ON p.photo_ref IS NOT NULL AND n.id=p.notes_page_id
                    AND n.scope_kind='workspace' AND n.scope_id=:workspace
                LEFT JOIN memory_revisions r ON r.item_id=n.id AND r.revision=n.current_revision
                LEFT JOIN media_intents i ON i.id=p.photo_ref AND {HERO_AVAILABLE}
            """
        return {row["page_id"]: row for row in db.execute(
            f"SELECT {fields} FROM json_each(:ids) wanted CROSS JOIN knowledge_pages p ON p.id=wanted.value "
            f"{joins} WHERE p.workspace_id=:workspace AND p.state='current'",
            {"ids": _json(ids), "workspace": workspace, "agent": False})}

    def _pin_links(self, db, actor, topic, pins, *, summary=False):
        """Resolve the original sequences to current, readable saves in one outcome pass."""
        ids = {p["id"] for p in pins if p["kind"] == "link"}
        if not ids:
            return {}
        workspace = self._pin_workspace(db, actor, topic)
        if workspace is None:
            return {}
        groups = saved_link_groups(db, workspace, titles=summary)
        return {str(row["seq"]): group[0] for group in groups.values() if not group[0]["removed"]
                for row in group if str(row["seq"]) in ids}

    def _pin_pages(self, db, actor, topic, pins, *, summary=False):
        ids = [p["id"] for p in pins if p["kind"] == "page"]
        if not ids:
            return {}
        workspace = self._pin_workspace(db, actor, topic)
        # Look far enough beyond character 160 to recognize even a single clipped
        # '<' and the preceding blank separator (up to two CRLFs).
        # A membership check needs neither text nor a second read.
        # A run of whitespace spanning that whole boundary can also be
        # indentation before a marker arbitrarily far beyond the probe.
        limit = 160
        marker = "<!-- theseus-card: "
        rows = db.execute(
            "SELECT i.id,i.scope_kind,i.scope_id,i.current_revision,substr(r.title,1,513) AS title,"
            "CASE WHEN :summary=0 THEN '' WHEN instr(substr(r.body,1,:probe),:marker) "
            "OR trim(substr(r.body,:limit,5),:space)='' THEN r.body "
            "ELSE substr(r.body,1,:limit) END AS excerpt,o.recorded_ms AS edited_ms "
            "FROM json_each(:ids) wanted CROSS JOIN memory_items i ON i.id=wanted.value "
            "JOIN memory_revisions r ON r.item_id=i.id AND r.revision=i.current_revision "
            "LEFT JOIN operations o ON o.actor_id=r.author_id AND o.id=r.operation_id "
            "WHERE r.deleted=0 AND ((i.scope_kind='topic' AND i.scope_id=:topic) "
            "OR (i.scope_kind='workspace' AND i.scope_id=:workspace))",
            {"ids": _json(ids), "topic": topic["id"], "workspace": workspace, "summary": summary, "space": TABLE_WHITESPACE,
             "probe": limit + 4 + len(marker) - 1, "marker": marker, "limit": limit})
        return {row["id"]: dict(row, excerpt=pin_excerpt(row["excerpt"], limit)) for row in rows}

    def _check_new_pin(self, db, actor, topic, pin):
        kind = pin["kind"]
        if kind == "wiki_page":
            if pin["id"] not in self._pin_wiki_pages(db, actor, topic, [pin]):
                raise Refusal("FORBIDDEN", "No readable current wiki page in this outcome")
            return
        if kind == "page":
            if pin["id"] not in self._pin_pages(db, actor, topic, [pin]):
                raise Refusal("FORBIDDEN", "No readable Notebook page in this topic or outcome")
            return
        mid = pin["id"]
        access = self._message_access(db, actor, mid)
        if access["topic_id"] != topic["id"]:
            raise Refusal("FORBIDDEN", "Pin a readable message in this topic")
        root = StackRoots(db, actor).root(mid)
        if kind in ATTACHMENT_KINDS:
            attachments, pictures = _attachments(db, actor, [pin])
            if _identity(pin) not in attachments:
                raise Refusal("FORBIDDEN", f"No readable {kind}")
            if kind == "picture":
                pin["image_count_at_pin"] = len(pictures[mid])
        elif kind in ("dossier", "cover") and mid != root:
            raise Refusal("INVALID_ARGUMENT", "Pin a dossier or cover from its opening card")
        if (self._act_value(db, root, "trash", actor) or {}).get("trashed"):
            raise Refusal("INVALID_ARGUMENT", "Restore this dossier before pinning it")

    def _keep_pins(self, db, actor, topic, pins, links=None):
        if links is None:
            links = self._pin_links(db, actor, topic, pins)
        messages = _kept_ids(db, actor, {p["id"] for p in pins if p["kind"] in MESSAGE_KINDS})
        attachments, _ = _attachments(db, actor, pins, keep_held=True)
        pages = self._pin_pages(db, actor, topic, pins)
        wiki_pages = self._pin_wiki_pages(db, actor, topic, pins)
        return [p for p in pins if (p["kind"] in MESSAGE_KINDS and p["id"] in messages)
                or _identity(p) in attachments
                or (p["kind"] == "page" and p["id"] in pages)
                or (p["kind"] == "wiki_page" and p["id"] in wiki_pages)
                or (p["kind"] == "link" and p["id"] in links)]

    def _add_pin(self, db, reader, topic, pin, *, first=False):
        key = _key(reader, topic["id"])
        pins = _saved(db, key)
        links = None
        if pin["kind"] == "link":
            links = self._pin_links(db, reader, topic, pins + [pin])
            current = links.get(pin["id"])
            if current is None or str(current["seq"]) != pin["id"]:
                raise Refusal("FORBIDDEN", "No readable saved Link with that sequence")
            if any(p["kind"] == "link" and links.get(p["id"]) == current for p in pins):
                return False
        else:
            identity = _identity(pin)
            present = any(_identity(p) == identity for p in pins)
            # Preserve the original no-op on message pins. An attachment or page
            # can become unavailable while the containing topic remains readable.
            if not present or pin["kind"] not in MESSAGE_KINDS:
                self._check_new_pin(db, reader, topic, pin)
            if present:
                return False
        if len(pins) >= MAX_PINS:
            pins = self._keep_pins(db, reader, topic, pins, links)
            if len(pins) >= MAX_PINS:
                raise Refusal("PIN_LIMIT", "Unpin a row before adding another. This topic can hold 50 pins.")
        if "pinned_ms" not in pin:
            pin["pinned_ms"] = _now_ms()
        pins.insert(0 if first else len(pins), pin)
        _save_pins(db, key, pins)
        return True

    def _command_topic_pin_set(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        kind, pinned = args.get("kind"), args.get("pinned")
        if (set(args) != {"kind", "pinned"} or not isinstance(kind, str) or kind not in KINDS
                or type(pinned) is not bool):
            raise Refusal("INVALID_ARGUMENT", "Choose a pin kind and whether it is pinned")
        field = {"page": "item_id", "wiki_page": "page_id", "link": "link_seq"}.get(kind, "message_id")
        fields = {"topic_id", field}
        if kind in ATTACHMENT_KINDS:
            fields.add("attachment_id")
        if set(target) != fields:
            raise Refusal("INVALID_ARGUMENT", "Choose a target for this kind of pin")
        if "for_actor" in envelope:
            raise Refusal("FORBIDDEN", "Topic pins belong to the signed-in reader")
        topic = self._pin_topic(db, actor, target["topic_id"])
        pin_id = str(link_sequence(target[field])) if kind == "link" else _identifier(target[field], field)
        pin = {"kind": kind, "id": pin_id}
        if kind in ATTACHMENT_KINDS:
            pin["attachment_id"] = _identifier(target["attachment_id"], "attachment_id")
        if pinned:
            changed = self._add_pin(db, actor, topic, pin)
        else:
            key = _key(actor, topic["id"])
            pins = _saved(db, key)
            identity = _identity(pin)
            kept = [p for p in pins if _identity(p) != identity]
            # The strip can unpin by the original ID even after losing access.
            # Knowledge offers Unpin on the current save, which may be an alias.
            if kind == "link" and len(kept) == len(pins):
                links = self._pin_links(db, actor, topic, pins)
                kept = [p for p in pins if p["kind"] != "link" or p["id"] not in links
                        or links[p["id"]]["seq"] != target["link_seq"]]
            changed = len(kept) != len(pins)
            if changed:
                _save_pins(db, key, kept)
        if changed:
            self._change(db, "actor", actor, "topic_pins", topic["id"], self._commit_seq(db) + 1)
        return dict(target, kind=kind, pinned=pinned, changed=changed), []

    def _view_rail_pins(self, db, actor, args):
        if self._actor(db, actor)["kind"] != "human":
            raise Refusal("FORBIDDEN", "Only a signed-in person can read their pins")
        limit = _page_size({"limit": args.get("limit", 8)})
        # The encoded actor includes its closing quote. Comma and the next
        # ASCII character bound precisely this reader's metadata index range.
        prefix = PREFIX + _json([actor])[:-1]
        keys = db.execute("SELECT key FROM metadata WHERE key>=? AND key<? ORDER BY key",
                          (prefix + ",", prefix + "-"))
        rows, roots = [], StackRoots(db, actor)
        for (key,) in keys:
            try:
                reader, tid = json.loads(key[len(PREFIX):])
                if reader != actor or key != _key(actor, tid):
                    continue
                topic = self._pin_topic(db, actor, tid)
            except (ValueError, TypeError, RecursionError):
                continue
            except Refusal as error:
                if error.code not in ("FORBIDDEN", "INVALID_ARGUMENT"):
                    raise
                continue
            rows.extend(_rail_rows(db, actor, topic, _saved(db, key), roots))

        # Stable ties retain topic key order and newest saved position.
        rows.sort(key=lambda row: -row["pinned_ms"])
        stamp = sha256(_json(rows).encode()).hexdigest()
        cursor = args.get("cursor")
        start = 0
        if cursor is not None:
            if cursor[0] != stamp or cursor[1] >= len(rows):
                raise Refusal("INVALID_ARGUMENT", "Read pinned rows from the beginning")
            start = cursor[1]

        # Only displayed dossiers need pending deliveries and current waits.
        # A pinned message never needs the history of its reply branch.
        page = rows[start:start + limit + 1]
        wanted = defaultdict(set)
        for item in page[:limit]:
            if item["kind"] == "dossier":
                wanted[item["topic_id"]].add(item["root_id"])
        unread = {tid: dossier_unread_for_roots(db, actor, tid, roots, ids) for tid, ids in wanted.items()}
        counts = {}
        waits = self._dossier_wait_kinds(db, actor, None, counts, topics=list(wanted)) if wanted else {}
        for item in page[:limit]:
            if item["kind"] == "dossier":
                root = item["root_id"]
                item.update(unread[item["topic_id"]][root])
        _pin_waits((item for item in page[:limit] if item["kind"] == "dossier"), waits, counts)
        _attach_pin_refreshes(db, page[:limit])
        return _bounded_page(dict(instance_id=self.instance_id, total=len(rows)), page, limit,
                             lambda item: item, lambda item: [stamp, start + page.index(item) + 1])

    def _view_topic_pins(self, db, actor, args):
        scope = self._pin_topic(db, actor, args.get("topic_id"))
        topic = scope["id"]
        pins = _saved(db, _key(actor, topic))
        answer = {"instance_id": self.instance_id, "topic_id": topic, "pins": [], "has_trashed_pins": False}
        if not pins:
            return answer
        pages = self._pin_pages(db, actor, scope, pins, summary=True)
        wiki_pages = self._pin_wiki_pages(db, actor, scope, pins, summary=True)
        links = self._pin_links(db, actor, scope, pins, summary=True)
        if any(pin["kind"] in ATTACHMENT_KINDS for pin in pins):
            answer["has_attachment_pins"] = True
        attachments, pictures = _attachments(db, actor, pins)
        carriers = {mid for _, mid, _ in attachments}
        messages = {p["id"] for p in pins if p["kind"] in MESSAGE_KINDS}
        targets = _targets(db, actor, topic, messages | carriers)
        picture_ids = {mid for kind, mid, _ in attachments if kind == "picture"}
        updates = _picture_updates(db, {mid for mid in picture_ids if mid in targets and targets[mid]["topic_id"] == topic})
        # Attachments share root resolution and Trash with message pins, but
        # need no unread counts or branch traversal, even after a move.
        local = {mid for mid in messages if mid in targets and targets[mid]["topic_id"] == topic}
        roots = StackRoots(db, actor)
        eligible = list(dossier_unread_rows(db, actor, topic, roots=roots)) if local else []
        roots.prefetch(local | carriers | {row["id"] for row in eligible}, minimum=1)
        root_ids = {mid: roots.root(mid) for mid in local | carriers}
        root_rows = {**targets, **_targets(db, actor, topic, set(root_ids.values()) - targets.keys())}
        wanted = {root_ids[mid] for mid in local} & root_rows.keys()
        unread = dossier_unread_for_roots(db, actor, topic, roots, wanted, eligible=eligible)
        branches = {root: root_rows[root]["through_seq"] for root in wanted if root_rows[root]["through_seq"] is not None}
        branches.update({pin["id"]: branches.get(pin["id"]) for pin in pins if pin["kind"] == "message" and pin["id"] in local})
        counts = _reply_counts(db, actor, [{"id": mid, "through": through} for mid, through in branches.items()],
                               Counter(row["id"] for row in eligible if roots.root(row["id"]) in wanted))

        for pin in pins:
            mid, kind = pin["id"], pin["kind"]
            if kind == "link":
                link = links.get(mid)
                if link is None:
                    answer["pins"].append(dict(kind=kind, id=mid, gone=True))
                else:
                    answer["pins"].append(dict(kind=kind, id=mid, link_seq=link["seq"],
                                               url=link["url"], title=link["title"]))
                continue
            if kind == "wiki_page":
                page = wiki_pages.get(mid)
                if page is not None:
                    photo = None
                    if page["id"] is not None:
                        photo = {"attachment": self._wiki_photo_attachment(page),
                                 "source_ref": {"kind": "memory", "id": page["item_id"], "revision": page["revision"]}}
                    answer["pins"].append(dict(pin, title=page["title"][:512], title_cut=len(page["title"]) > 512,
                                               page_kind=page["page_kind"], photo=photo,
                                               page_topic_id=page["page_topic_id"]))
                continue
            if kind == "page":
                page = pages.get(mid)
                if page is not None:
                    answer["pins"].append(dict(pin, title=page["title"][:512], title_cut=len(page["title"]) > 512,
                                               revision=page["current_revision"],
                                               excerpt=page["excerpt"], edited_ms=page["edited_ms"],
                                               scope_kind=page["scope_kind"], scope_id=page["scope_id"]))
                continue
            if kind in ATTACHMENT_KINDS and _identity(pin) not in attachments:
                continue
            row = targets.get(mid)
            if row is None:
                continue
            if row["trashed"]:
                answer["has_trashed_pins"] = True
                continue
            moved = row["topic_id"] != topic
            if not moved or kind in ATTACHMENT_KINDS:
                root = root_ids[mid]
                root_row = root_rows.get(root)
                if root_row is None:
                    continue
                if root_row["trashed"]:
                    answer["has_trashed_pins"] = True
                    continue
            if moved:
                destination = ({"id": row["topic_id"], "title": row["destination"], "workspace_id": row["destination_workspace"]}
                               if row["destination_workspace"] is not None else None)
                answer["pins"].append(dict(pin, moved=True, destination=destination))
                continue
            if kind in ATTACHMENT_KINDS:
                file = attachments[_identity(pin)]
                summary = dict(pin, root_id=root, title=file["name"], mime_type=file["content_type"],
                               source_ref={"kind": "message", "id": mid}, attachment=file)
                if kind == "file":
                    summary["size_bytes"] = file.get("size_bytes")
                else:
                    images = pictures[mid]
                    if mid in updates:
                        summary["update_message"] = updates[mid]
                    if "image_count_at_pin" in pin and len(images) > pin["image_count_at_pin"]:
                        summary["latest_attachment"] = next(reversed(images.values()))
                answer["pins"].append(summary)
                continue
            source = row if kind == "message" else root_row
            title = _pin_title(source, kind)
            summary = dict(pin, root_id=root, title=title,
                           dimmed=root_row["through_seq"] is not None and not counts[root]["reopened"],
                           unread=counts[mid]["unread"] if kind == "message" else unread[root]["unread"])
            if kind == "dossier":
                summary["author_name"] = source["author_name"]
                if mid != root:
                    summary["joined_title"] = _pin_title(row, "message")
            if kind == "cover" and source["agent_writer"]:
                summary["agent_writer"] = source["agent_writer"]
            if kind == "message":
                summary.update(author_id=row["author_id"], author_name=row["author_name"], replies=counts[mid]["replies"])
                if not row["removal"] and not row["withdrawn"]:
                    summary.update(sent_ms=row["sent_ms"], edited_ms=row["edited_ms"])
            answer["pins"].append(summary)
        _attach_pin_refreshes(db, answer["pins"])
        dossiers = [pin for pin in answer["pins"] if pin["kind"] == "dossier" and not pin.get("moved")]
        if dossiers:
            wait_counts = {}
            waits = self._dossier_wait_kinds(db, actor, None, wait_counts, topics=[topic])
            _pin_waits(dossiers, waits, wait_counts)
        return answer
