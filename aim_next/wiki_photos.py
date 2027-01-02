from __future__ import annotations

from . import image_dimensions
from .contract import LIMITS, Refusal, _bounded_page, _page_size
from .delivery import _now_ms
from .file_tags import FILE_AVAILABLE
from .media import INLINE_TYPES
from .message_edit import reading
from .research_wikis import FILE_SOURCE_CARRIER, SOURCE_VISIBLE
from .wiki_notes import NOTES_PREFIX


PHOTO_TYPES = ", ".join(f"'{kind}'" for kind in sorted(INLINE_TYPES))

# The Wiki grants access to its own workspace, never to a moved Notebook.
# Join only the linked current revision and its bounded attachment list.
NOTES_MEDIA = f"""
    SELECT DISTINCT i.id,i.name,i.content_type,i.size_bytes,i.inline,
           r.item_id,r.revision,i.actor_id=:actor AS from_you
    FROM memory_items n
    CROSS JOIN memory_revisions r ON r.item_id=n.id AND r.revision=n.current_revision
    CROSS JOIN json_each(r.attachments) a
    CROSS JOIN media_intents i ON i.id=json_extract(a.value,'$.id')
    WHERE n.id=:note AND n.scope_kind='workspace' AND n.scope_id=:workspace
      AND NOT r.deleted AND (NOT :agent OR NOT r.draft) AND i.id IS NOT :hero AND {FILE_AVAILABLE}
"""

# Use the page's current facts and the same readable-source predicates as the
# research Wiki. Keep the exact carrier alongside the descriptor for byte reads.
ATTACHED = f"""
    WITH notes AS MATERIALIZED ({NOTES_MEDIA}), citations AS MATERIALIZED (
        SELECT s.kind,s.ref,s.revision,nullif(s.label,'') AS label,min(f.id) AS fact_id
        FROM knowledge_facts f INDEXED BY knowledge_page_facts
        CROSS JOIN knowledge_sources s ON s.fact_id=f.id
        WHERE f.about=:page AND f.workspace_id=:workspace AND f.state='current'
          AND s.kind IN ('file','message','page')
        GROUP BY s.kind,s.ref,s.revision,s.label
    ), projected AS (
        SELECT s.*, {FILE_SOURCE_CARRIER} AS carrier_id FROM citations s
    ), visible AS (
        SELECT s.* FROM projected s WHERE {SOURCE_VISIBLE}
    ), attached AS (
        SELECT s.ref AS media_id,s.label,s.fact_id,'message' AS source_kind,s.carrier_id AS source_id,NULL AS revision
        FROM visible s WHERE s.kind='file'
        UNION ALL
        SELECT json_extract(a.value,'$.id'),NULL,s.fact_id,'message',m.id,NULL
        FROM visible s CROSS JOIN messages m ON m.id=s.ref
        CROSS JOIN json_each(m.attachments) a WHERE s.kind='message'
        UNION ALL
        SELECT json_extract(a.value,'$.id'),NULL,s.fact_id,'memory',saved.item_id,saved.revision
        FROM visible s CROSS JOIN memory_items n ON n.id=s.ref
        CROSS JOIN memory_revisions saved ON saved.item_id=n.id
          AND saved.revision=coalesce(s.revision,n.current_revision)
        CROSS JOIN json_each(saved.attachments) a WHERE s.kind='page'
        UNION ALL
        SELECT id,NULL,NULL,'memory',item_id,revision FROM notes WHERE inline
    ), pictures AS (
        SELECT i.id,i.name,i.content_type,i.size_bytes,i.sha256,i.inline,a.source_kind,a.source_id,
               a.revision,a.label,a.fact_id
        FROM attached a CROSS JOIN media_intents i ON i.id=a.media_id
        WHERE i.content_type IN ({PHOTO_TYPES})
          AND (i.inline OR (a.source_kind='message' AND a.source_id<>'')) AND {FILE_AVAILABLE}
    )
"""
# Only a Photos list needs the addition order. For each current Notes picture,
# walk this item's revisions backwards to its last absence. An ordinary Notes
# edit leaves the key alone and removing then restoring a photo gives it a
# fresh key. A positive revision sorts before the legacy, citation-only IDs.
PHOTOS = ATTACHED + """
    , additions AS MATERIALIZED (
        SELECT n.*,coalesce((
            SELECT prev.revision+1 FROM memory_revisions prev
            WHERE prev.item_id=n.item_id AND prev.revision<n.revision
              AND NOT EXISTS (SELECT 1 FROM json_each(prev.attachments) old
                              WHERE json_extract(old.value,'$.id')=n.id)
            ORDER BY prev.revision DESC LIMIT 1
        ),1) AS added_revision
        FROM notes n WHERE n.inline
    ), ranked AS (
        SELECT p.*,n.from_you,saved.recorded_ms AS added_ms,coalesce(n.added_revision,0) AS sort_revision,
            row_number() OVER (PARTITION BY p.id ORDER BY p.fact_id IS NULL,p.label IS NULL,p.source_id='',
                p.source_kind,p.source_id,p.revision DESC,p.label,p.fact_id) AS chosen
        FROM pictures p LEFT JOIN additions n ON n.id=p.id
        LEFT JOIN memory_revisions r ON r.item_id=n.item_id AND r.revision=n.added_revision
        LEFT JOIN operations saved ON saved.actor_id=r.author_id AND saved.id=r.operation_id
    )
    SELECT * FROM ranked WHERE chosen=1 AND (
        :after='' OR sort_revision<:after_revision OR (sort_revision=:after_revision AND id>:after)
    ) ORDER BY sort_revision DESC,id LIMIT :limit
"""
HAS_PHOTOS = ATTACHED + "SELECT EXISTS (SELECT 1 FROM pictures)"

# Shared by the single-page view and the pin strip. The caller admits
# the Notes item and selects its current revision before applying this rule.
HERO_AVAILABLE = f"""
    NOT r.deleted AND (NOT :agent OR NOT r.draft)
    AND i.inline AND i.content_type IN ({PHOTO_TYPES}) AND {FILE_AVAILABLE}
    AND EXISTS (SELECT 1 FROM json_each(r.attachments) a WHERE json_extract(a.value,'$.id')=i.id)
"""

HERO = f"""
    SELECT i.id,i.name,i.content_type,i.size_bytes,i.sha256,i.inline
    FROM memory_revisions r CROSS JOIN media_intents i ON i.id=:photo
    WHERE r.item_id=:note AND r.revision=:revision AND {HERO_AVAILABLE}
"""

CHANGED_NOTE_PAGES = """
    SELECT f.about AS id,f.workspace_id
    FROM knowledge_sources s INDEXED BY knowledge_source_ref
    CROSS JOIN knowledge_facts f ON f.id=s.fact_id
    WHERE s.kind='page' AND s.ref=? AND f.state='current' AND f.about IS NOT NULL
    UNION
    SELECT id,workspace_id FROM knowledge_pages
    WHERE id=? AND notes_page_id=? AND state='current'
"""


class WikiPhotos:
    @staticmethod
    def _wiki_media_params(page, actor, agent):
        return {"actor": actor, "agent": agent, "workspace": page["workspace_id"],
                "note": page["notes_page_id"] if page["state"] == "current" else None, "hero": page["photo_ref"]}

    def _signal_wiki_photo_notes(self, db, note_id, revision, *, moved=False):
        changed = moved or db.execute(
            "SELECT 1 FROM memory_revisions now JOIN memory_revisions old ON old.item_id=now.item_id"
            " AND old.revision=now.revision-1 WHERE now.item_id=? AND now.revision=?"
            " AND (now.attachments<>old.attachments OR now.draft<>old.draft OR now.deleted<>old.deleted)",
            (note_id, revision),
        ).fetchone()
        if changed:
            self._signal_wiki_note_pages(db, note_id)

    def _signal_wiki_note_pages(self, db, note_id):
        page_id = note_id[len(NOTES_PREFIX):] if note_id.startswith(NOTES_PREFIX) else None
        for page in db.execute(CHANGED_NOTE_PAGES, (note_id, page_id, note_id)).fetchall():
            self._signal_wiki_page(db, page["id"], page["workspace_id"])

    def _wiki_photo_attachment(self, row):
        attachment = self._media_descriptor(row)
        attachment.pop("instance_id")
        attachment["id"] = attachment.pop("media_id")
        return attachment

    def _wiki_hero_photo(self, db, actor, page, agent):
        if not page["photo_ref"] or not page["notes_page_id"]:
            return None
        try:
            note = self._memory_identity(db, actor, page["notes_page_id"])
        except Refusal as error:
            if error.code != "FORBIDDEN":
                raise
            return None
        ref = {"kind": "memory", "id": note["id"], "revision": note["current_revision"]}
        row = db.execute(HERO, {
            "note": note["id"], "revision": ref["revision"], "photo": page["photo_ref"], "agent": agent,
        }).fetchone()
        if row is None:
            return None
        return {"attachment": self._wiki_photo_attachment(row),
                "caption": page["name"], "source_ref": ref}

    def _view_knowledge_page_photos(self, db, actor, args):
        page = self._wiki_frame_page(db, actor, args.get("wiki_id"), args.get("page_id"))
        limit = _page_size({"limit": 12, **args})
        current = reading.get()
        now = current.now if current else _now_ms()
        agent = self._actor_kind(db, actor) == "agent"
        cursor = args.get("cursor", "")
        after_revision, after = cursor if isinstance(cursor, list) else (0, cursor)
        params = {
            **self._wiki_media_params(page, actor, agent),
            "hold_since": now - LIMITS["edit_hold_ms"],
            "page": page["id"], "after": after, "after_revision": after_revision, "limit": limit + 1,
        }
        answer = {"instance_id": self.instance_id, "wiki_id": args["wiki_id"], "page_id": page["id"]}
        if "cursor" not in args:
            answer["hero"] = self._wiki_hero_photo(db, actor, page, agent)
        if args.get("overview"):
            answer["has_photos"] = bool(db.execute(HAS_PHOTOS, params).fetchone()[0])
            return answer
        rows = db.execute(PHOTOS, params).fetchall()

        def photo(row):
            result = {"attachment": self._wiki_photo_attachment(row), "caption": row["label"] or row["name"],
                      "fact_id": row["fact_id"]}
            if row["fact_id"] is None:
                result.update(from_you=bool(row["from_you"]), added_ms=row["added_ms"])
            if row["source_id"]:
                ref = {"kind": row["source_kind"], "id": row["source_id"]}
                if row["revision"] is not None:
                    ref["revision"] = row["revision"]
                result["source_ref"] = ref
            return result

        keys = {row["id"]: [row["sort_revision"], row["id"]] if row["sort_revision"] else row["id"]
                for row in rows}
        items = [photo(row) for row in rows]
        visible = items[:limit]
        if answer.get("hero"):
            visible.append(answer["hero"])
        image_dimensions.measure_page(db, visible)
        return _bounded_page(answer, items, limit, dict, lambda item: keys[item["attachment"]["id"]])
