from __future__ import annotations

"""Fit a topic opening before Store accounts for the words it hands out."""

import logging

from .contract import LIMITS, Refusal, _json
from .message_edit import plain


def _size(value):
    return len(_json(plain(value)).encode("utf-8"))


def _remove(feed, ids):
    feed["items"] = [row for row in feed["items"] if row["id"] not in ids]
    if "positions" in feed:
        positions = feed["positions"]
        feed["positions"] = {row["stack_position_ref"]: positions[row["stack_position_ref"]]
                             for row in feed["items"]}


class OpeningPage:
    """Page boundaries from the authorized scan, never sent on the wire."""

    def __init__(self):
        self.recent = {}
        self.attention = {}
        self.exchanges = {}
        self.cursors = []
        self.before_replies = None
        self.reply_total = 0

    def fit(self, answer):
        feed = answer["feed"]
        counts = feed["counts"]
        optional = [(counts, "waiting_roots", counts.pop("waiting_roots"))]
        optional.extend((answer, key, answer.pop(key)) for key in ("marks", "pipeline_row") if key in answer)
        reply = answer.pop("reply_editor", None)
        limit = LIMITS["summary_utf8_bytes"]
        size = _size(answer)
        if size > limit:
            answer["editor"] = None
            size = _size(answer)
        if size > limit:
            size = self._trim(answer, size, limit)
        for target, key, value in optional:
            # Replace the braces by a comma. Both objects already have fields.
            extra = _size({key: value}) - 1
            if size + extra <= limit:
                target[key] = value
                size += extra
            else:
                reply = None
        if reply is not None and answer["editor"] is not None:
            extra = _size({"reply_editor": reply}) - 1
            if size + extra <= limit:
                answer["reply_editor"] = reply
                size += extra
        # Even an empty list must not displace writing, an unread reply or
        # a dossier. Keep the marks out of earlier preview calculations.
        if self.recent:
            recent = self.recent["done_recent"]
            room = limit - size
            extra = _size(self.recent) - 1
            if extra > room and recent:
                self.recent["done_recent_more"] = True
                extra = _size(self.recent) - 1
                while recent and extra > room:
                    extra -= _size(recent.pop()) + bool(recent)
            if extra <= room:
                feed.update(self.recent)
        return answer

    def _trim(self, answer, size, limit):
        feed = answer["feed"]
        dossiers = feed["dossiers"]
        # Log only fixed field labels and byte counts. Nested keys can be
        # reader identities. Never log a value, cursor or per-author map.
        parts = {k: _size(v) for k, v in answer.items()}
        parts["feed_parts"] = {k: _size(v) for k, v in feed.items()}
        before = len(dossiers)
        if self.attention:
            _remove(feed, self.attention)
            size = _size(answer)
        if size > limit and self.exchanges:
            for dossier in reversed(dossiers):
                extra = self.exchanges.get(dossier["root_id"])
                if extra:
                    ids, history = extra
                    _remove(feed, set(ids))
                    dossier.update(history)
                    size = _size(answer)
                    if size <= limit:
                        break
        while size > limit and len(dossiers) > 1:
            root = dossiers.pop()["root_id"]
            _remove(feed, {row["id"] for row in feed["items"]
                           if (row["stack_position_ref"] if "stack_position_ref" in row
                               else row["stack_position"]["root_id"]) == root})
            feed["next_cursor"] = self.cursors[len(dossiers) - 1]
            size = _size(answer)
        if size > limit and dossiers and len(feed["items"]) > 1:
            # A preview can contain sparse replies, not just a contiguous
            # tail. Start history immediately above the newest visible reply.
            first = dossiers[0]
            _remove(feed, {row["id"] for row in feed["items"] if row["id"] != first["root_id"]})
            first.pop("new_after_sent", None)
            first.update(message_cursor=self.before_replies, reply_total=self.reply_total)
            if first["view"] == "chat":
                first["earlier_count"] = self.reply_total
            size = _size(answer)
        if size > limit and "positions" in feed:
            # Empty tables and one-row tables can cost more than inline.
            positions = feed.pop("positions")
            feed.pop("position_format")
            for row in feed["items"]:
                row["stack_position"] = positions[row.pop("stack_position_ref")]
                if "cover_ref" in (row.get("acts") or {}):
                    row["acts"].pop("cover_ref")
                    row["acts"]["cover"] = row["stack_position"]["cover"]
            size = _size(answer)
        logging.getLogger(__name__).warning("topic_opening trimmed threads=%d bytes=%s remaining=%d limit=%d",
                                            before - len(dossiers), _json(parts), size, limit)
        if size > limit:
            raise Refusal("VIEW_TOO_LARGE", "The topic opening cannot fit in the bounded response")
        return size
