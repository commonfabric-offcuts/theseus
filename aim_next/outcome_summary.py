from __future__ import annotations

"""Reader-specific counts and keyset pages for the Outcome Feed."""

from .contract import READABLE, Refusal, _bounded_page, _json, _page_size, _prefix
from .message_edit import words


class OutcomeSummary:
    def _summary_waiting(self, db, actor, workspace):
        # The rail counts actionable dossiers, not deliveries. The same
        # projection excludes snoozed, Checking, settled and invisible waits.
        rows = []
        for root, authors, kind in self._counted_waiting_dossiers(db, actor, workspace_id=workspace):
            entries = (entry for sources in authors.values() for entry in sources.values())
            source, wait, _ = max(entries, key=lambda entry: (bool(entry[1].get("ask_id")), entry[0]["seq"]))
            rows.append({"topic_id": root["topic_id"], "message_id": source["id"], "by": source["author_id"],
                         "seq": source["seq"], "kind": kind, "answerable": bool(wait.get("ask_id"))})
        return sorted(rows, key=lambda row: row["seq"], reverse=True)

    def _summary_building(self, db, workspace):
        pipeline = self._pipeline_row(db, workspace)
        if pipeline is None or not pipeline["enabled"]:
            return []
        # Start with the open stages, never the history of a pipeline.
        return db.execute(
            "SELECT i.number FROM pipeline_stage_entries e INDEXED BY open_entries "
            "JOIN pipeline_pieces p ON p.id=e.piece_id "
            "JOIN pipeline_piece_members m ON m.piece_id=p.id AND m.left_ms IS NULL "
            "JOIN pipeline_items i ON i.workspace_id=m.workspace_id AND i.number=m.number "
            "WHERE e.workspace_id=? AND e.left_ms IS NULL AND p.kind='piece' "
            "ORDER BY i.number", (workspace,)).fetchall()

    def _summary_new(self, db, actor, workspace):
        # The Feed has its own unread position. Only count other readable
        # topics, and only look up topics with pending deliveries or marks.
        counts = self._unread(db, actor, workspaces=[workspace])
        keys = [key for key, row in counts.items() if row[0]]
        return [{"topic_id": row["id"], "unread": counts[row["id"]][0]} for row in db.execute(
            "SELECT t.id FROM json_each(:ids) ids CROSS JOIN topics t ON t.id=ids.value "
            "JOIN workspaces w ON w.id=t.workspace_id WHERE t.workspace_id=:workspace AND t.kind='topic' "
            "AND t.archived=0 AND t.replaced_by IS NULL AND " + READABLE + " ORDER BY t.id",
            {"actor": actor, "workspace": workspace, "ids": _json(keys)})]

    def _view_outcome_summary(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get("workspace_id"))["id"]
        reads = {"waiting": lambda: self._summary_waiting(db, actor, workspace),
                 "building": lambda: self._summary_building(db, workspace),
                 "new": lambda: self._summary_new(db, actor, workspace)}
        answer = {"instance_id": self.instance_id, "workspace_id": workspace}

        def count(name, rows):
            return sum(row["unread"] for row in rows) if name == "new" else len(rows)

        if "section" not in args:
            if set(args) - {"workspace_id"}:
                raise Refusal("INVALID_ARGUMENT", "A summary page names the list to read")
            return dict(answer, counts={name: count(name, read()) for name, read in reads.items()})
        section = args["section"]
        if not isinstance(section, str) or section not in reads:
            raise Refusal("INVALID_ARGUMENT", "Read a waiting, building or new summary sheet")
        cursor, limit = args.get("cursor"), _page_size(args)
        key = {"waiting": "seq", "building": "number", "new": "topic_id"}[section]
        rows = reads[section]()

        def item(row):
            # Fetch text only for the requested page, with the same prefix
            # and message edit protections as the other dossier previews.
            if section == "building":
                title = db.execute("SELECT substr(CAST(title AS BLOB),1,1025) FROM pipeline_items "
                                   "WHERE workspace_id=? AND number=?", (workspace, row["number"])).fetchone()
            else:
                title = db.execute("SELECT substr(CAST(title AS BLOB),1,1025) FROM topics WHERE id=?",
                                   (row["topic_id"],)).fetchone()
            result = dict(row, title=_prefix(title[0])[0])
            if section == "waiting" and row["answerable"]:
                result["question"] = db.execute("SELECT " + words("m", chars=512)
                                                + " FROM messages m WHERE m.id=?", (row["message_id"],)).fetchone()[0]
            return result

        page = []
        for row in rows:
            if cursor is None or (row[key] < cursor if section == "waiting" else row[key] > cursor):
                page.append(row)
                if len(page) > limit:
                    break
        return _bounded_page(dict(answer, section=section, count=count(section, rows)), page, limit, item, key)
