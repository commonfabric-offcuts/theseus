from __future__ import annotations

import json


PIPELINE_ITEM_TITLE_BYTES = 500


LIMITS = {
    "root_post_candidates": 10,
    "body_utf8_bytes": 1048576, "recipients": 32, "topic_participants": 32, "workspace_members": 128,
    "topic_list_title_chars": 1000,
    "host_attention_chars": 160,
    "pulse_headline_chars": 140, "pulse_moves": 3, "pulse_move_chars": 100, "pulse_activity_messages": 3000,
    "pulse_course_topics": 50, "pulse_course_messages": 3000,
    "pulse_course_roots": 50, "pulse_course_lines": 5,
    "team_card_message_agents": 32,
    "page_default": 50, "page_max": 100, "summary_utf8_bytes": 131072,
    "http_envelope_bytes": 2097152, "image_bytes": 16777216,
    "attachment_count": 8, "attachment_bytes": 67108864,
    "memory_references": 32,
    "knowledge_subject_refs": 50,
    "id_links": 50,
    "dossier_batch_targets": 100,
    "folder_depth": 8, "folder_topic_ids": 100, "folder_name_utf8_bytes": 4096, "folder_tree_rows": 500,
    "rail_dim_choices": 2048,
    "workspace_links": 500, "link_url_utf8_bytes": 4096, "link_title_utf8_bytes": 1024,
    "media_file_bytes": 67108864, "media_name_utf8_bytes": 1024,
    # Bound the number of places and the bytes of their ids so lists carrying
    # an order keep room for their items. Each mixed place also has a fixed kind tag.
    "order_ids": 500, "order_utf8_bytes": 32768,
    # How long an open Edit holds its message from agents after its last renewal (docs/message-edit.md): about two
    # REWAKE_MS periods for an abandoned Edit; a person working in the field renews it with every save.
    "edit_hold_ms": 120000,
}

# Hosted Core transports small JSON results in the framed header.
HOSTED_JSON_FRAME_BYTES = LIMITS["http_envelope_bytes"] + 8192


# A reader can see a topic as its outcome's owner or member, its creator, or an active participant.
ACTOR_SEAT_ENDED = "EXISTS (SELECT 1 FROM hosted_seats WHERE agent_id=a.id AND end_state='ended')"

READABLE = ("(w.owner_id=:actor OR t.creator_id=:actor "
            "OR EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=t.workspace_id AND m.actor_id=:actor) "
            "OR EXISTS (SELECT 1 FROM topic_participants p WHERE p.topic_id=t.id AND p.actor_id=:actor AND p.active=1))")


def organises(record, actor):
    """Whether actor organises the outcome a workspace or topic row belongs to: its
    owner, or its coordinator while it has one (a NULL coordinator matches no one).
    Organising is everything the owner may do except hand the outcome on."""
    return actor is not None and actor in (record["owner_id"], record["coordinator_id"])


def topic_management_roles(db, actor, workspace_ids):
    """Fetch the reader's roles once for all outcomes represented on a topic page."""
    return {row["id"]: row for row in db.execute(
        "SELECT w.id,w.owner_id,w.coordinator_id,EXISTS ("
        "SELECT 1 FROM workspace_members m JOIN actors a ON a.id=m.actor_id "
        "WHERE m.workspace_id=w.id AND m.actor_id=? AND a.kind='human') AS human_member "
        "FROM workspaces w WHERE w.id IN (SELECT value FROM json_each(?))",
        (actor, json.dumps(workspace_ids)))}


def manages_topic(db, topic, actor, *, roles=None):
    """Topic management adds human outcome members without granting outcome rights."""
    if actor is None:
        return False
    workspace = topic["workspace_id"]
    role = topic if roles is None else roles[workspace]
    if topic["creator_id"] == actor or organises(role, actor):
        return True
    if roles is None:
        role = topic_management_roles(db, actor, [workspace])[workspace]
    return bool(role["human_member"])


class StoreError(Exception):
    """An unusable store or a non-business storage failure."""


class Refusal(Exception):
    def __init__(self, code, message, current_versions=None, recorded=None, *, details=None):
        self.code = code
        self.message = message
        self.current_versions = current_versions
        self.details = details
        self.recorded = (code != "INVALID_ARGUMENT") if recorded is None else recorded
        super().__init__(message)


def _json(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def _identifier(value, name="identifier"):
    if not isinstance(value, str) or not value or len(value) > 200 or any(ord(c) < 32 for c in value):
        raise Refusal("INVALID_ARGUMENT", "Invalid %s" % name)
    return value


def _body(value):
    if not isinstance(value, str):
        raise Refusal("INVALID_ARGUMENT", "Text must be a string")
    if len(value.encode("utf-8")) > LIMITS["body_utf8_bytes"]:
        raise Refusal("BODY_TOO_LARGE", "Writing exceeds the body limit; it has not been truncated")
    return value


def _page_size(args):
    limit = args.get("limit", LIMITS["page_default"])
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= LIMITS["page_max"]:
        raise Refusal("INVALID_ARGUMENT", "Invalid page size")
    return limit


def _prefix(raw, size=1024):
    """Decode a size+1 byte SQL prefix to at most size UTF-8 bytes, and say whether text was cut."""
    raw = bytes(raw)
    text = raw[:size].decode("utf-8", errors="ignore")
    return text, len(raw) > len(text.encode("utf-8"))


def _bounded_page(answer, rows, limit, item, key, *, pack=None, byte_limit=None):
    """Fill a page from limit + 1 rows and bound the final response, including any grouping."""
    items = []

    def response():
        cursor = None
        if items and len(rows) > len(items):
            cursor = key(items[-1]) if callable(key) else items[-1][key]
        page = dict(answer, items=list(items), next_cursor=cursor)
        return pack(page) if pack is not None else page

    # The bound measures the words, never the markers an agent view puts on them (message_edit.plain).
    from .message_edit import plain
    for row in rows[:limit]:
        items.append(item(row))
        over_budget = False
        if byte_limit is None:
            if len(_json(plain(response())).encode("utf-8")) > LIMITS["summary_utf8_bytes"]:
                over_budget = True
        else:
            over_budget = len(_json(plain(response())).encode("utf-8")) > byte_limit
        if over_budget:
            items.pop()
            if not items:
                raise Refusal("VIEW_TOO_LARGE", "A preview cannot fit in the bounded response")
            break
    return response()


def _revision(expected, name, actual):
    value = expected.get(name)
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise Refusal("INVALID_ARGUMENT", "An expected revision is required")
    if value != actual:
        raise Refusal("REVISION_CONFLICT", "Writing changed; preserve this attempt and reconcile", {name: actual})
