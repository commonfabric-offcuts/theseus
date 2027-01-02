from __future__ import annotations

"""The selected roots and their Core batch write preconditions."""

import json

from .contract import LIMITS, Refusal, _identifier
from .stacks import EMPTY, StackRoots, current_acts, dossier_members


SELECTION_MEMBERS = dossier_members("SELECT value,value FROM json_each(:roots)", carried=("root",))


class DossierSelection:
    def _view_dossier_selection(self, db, actor, args):
        ids = args.get("message_ids")
        limit = LIMITS["dossier_batch_targets"]
        if not isinstance(ids, list) or not 1 <= len(ids) <= limit:
            raise Refusal("INVALID_ARGUMENT", "Choose 1 to %d dossiers in one topic" % limit)
        ids = [_identifier(mid, "message_id") for mid in ids]
        if len(set(ids)) != len(ids):
            raise Refusal("INVALID_ARGUMENT", "Choose each dossier only once")
        topic = self._topic(db, actor, args.get("topic_id"))
        roots = StackRoots(db, actor)
        available, unavailable = {}, []
        for mid in ids:
            try:
                message, _ = self._acted_message(db, actor, {"message_id": mid}, topic=topic)
                canonical = roots.root(mid)
            except Refusal as error:
                if error.code not in ("FORBIDDEN", "STACK_CHANGED"):
                    raise
                canonical = None
            if canonical == mid:
                available[mid] = message
            else:
                unavailable.append(mid)

        ids = list(available)
        members = {
            row["root"]: (row["through"], json.loads(row["stars"]))
            for row in db.execute(
                SELECTION_MEMBERS + """
                SELECT p.root,max(m.seq) AS through,
                  json_group_object(m.id,s.revision) FILTER (WHERE json_extract(s.value,'$.starred')=1) AS stars
                FROM members p CROSS JOIN messages m ON m.id=p.id
                LEFT JOIN message_acts s ON s.id=(
                  SELECT a.id FROM message_acts a WHERE a.message_id=m.id AND a.kind='star' AND a.owner=:actor
                  ORDER BY a.revision DESC LIMIT 1
                )
                GROUP BY p.root
                """, {"roots": json.dumps(ids), "actor": actor})
        }
        items = []
        acts = current_acts(db, actor, ids, source_items=False, section_times=False)
        closed = self._closed(db, topic["workspace_id"])
        for mid, message in available.items():
            through, stars = members[mid]
            item = {"message_id": mid, "through": through, "starred": bool(stars), "stars": stars}
            state = acts.get(mid, EMPTY)
            item["cover_revision"] = state["cover_revision"]
            item["cover_refresh_pending"] = (state["cover_refresh"] or {}).get("phase") in ("asked", "updating")
            item["cover_refresh_eligible"] = False
            if closed is None and not item["cover_refresh_pending"]:
                try:
                    _, plan = self._plan_refresh(db, actor, message, topic, "cover", item, acts=state)
                    item["cover_refresh_eligible"] = plan is not None
                except Refusal as error:
                    if error.code not in ("COVER_WRITER_IS_YOU", "COVER_WRITER_UNAVAILABLE"):
                        raise
            for kind in ("star", "fold", "aside", "trash"):
                item[kind + "_revision"] = state.get(kind + "_revision", 0)
            items.append(item)

        return {"instance_id": self.instance_id, "topic_id": topic["id"], "items": items,
                "unavailable": unavailable, "commit_seq": self._commit_seq(db)}
