from __future__ import annotations

"""Private picture stars. Keep only identities and ordering in the topic index."""

import json

from . import image_dimensions
from .contract import Refusal, _bounded_page, _identifier, _json, _page_size, _revision
from .dossier_attachment_titles import IMAGE_TYPES
from .removal import value as removal
from .whispers import visible

MAX_STARS = 1024
MAX_BYTES = MAX_STARS * 1800  # two 200-character identifiers and a sequence per entry


def _key(actor, topic, *picture):
    return "image_stars.v1:" + _json([actor, topic, *picture])


def _index(db, key):
    row = db.execute("SELECT substr(CAST(value AS BLOB),1,?) FROM metadata WHERE key=?",
                     (MAX_BYTES + 1, key)).fetchone()
    if not row:
        return 0, {}
    try:
        seq, entries = json.loads(row[0])
        if (len(row[0]) > MAX_BYTES or type(seq) is not int or seq < 0
                or not isinstance(entries, list) or len(entries) > MAX_STARS):
            raise ValueError()
        stars = {}
        previous = seq + 1
        for mid, aid, star in entries:
            picture = _identifier(mid), _identifier(aid)
            if picture in stars or type(star) is not int or not 0 < star < previous:
                raise ValueError()
            stars[picture] = previous = star
        return seq, stars
    except (TypeError, ValueError, RecursionError, Refusal) as error:
        raise Refusal("IMAGE_STARS_INVALID", "Starred pictures could not be read.") from error


def _write(db, key, value):
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (key, _json(value)))


def _state(db, actor, topic, stars, picture):
    # Retain a fence after unstar, without filling the active index with tombstones.
    if picture in stars:
        return {"starred": True, "star_revision": stars[picture]}
    row = db.execute("SELECT value FROM metadata WHERE key=?", (_key(actor, topic, *picture),)).fetchone()
    return {"starred": False, "star_revision": int(row[0]) if row else 0}


def _picture(db, actor, topic, picture):
    mid, aid = picture
    message = db.execute("SELECT author_id,private_to,attachments FROM messages WHERE id=? AND topic_id=?",
                         (mid, topic)).fetchone()
    if not message or not visible(message, actor):
        return None
    item = {"topic_id": topic, "source_ref": {"kind": "message", "id": mid}, "attachment_id": aid}
    terminal = removal(db, mid)
    if terminal:
        return dict(item, removal=terminal)
    for file in json.loads(message["attachments"]):
        if file["id"] == aid and file.get("content_type") in IMAGE_TYPES:
            if db.execute("SELECT 1 FROM attachment_removals WHERE media_id=?", (aid,)).fetchone():
                return None
            return dict(item, attachment=file)
    return None


class ImageStars:
    def _source_image_stars(self, db, actor, source):
        pictures = [a["id"] for a in source.get("attachments", []) if a.get("content_type") in IMAGE_TYPES]
        if not pictures or self._actor(db, actor)["kind"] != "human":
            return
        topic = source["topic_id"]
        # Delivery of one addressed source need not grant the whole topic.
        try:
            self._topic(db, actor, topic)
        except Refusal as error:
            if error.code == "FORBIDDEN":
                return
            raise
        _, stars = _index(db, _key(actor, topic))
        source["image_stars"] = [
            dict(attachment_id=aid, **_state(db, actor, topic, stars, (source["source_ref"]["id"], aid)))
            for aid in pictures]

    def _command_image_star(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if "for_actor" in envelope or self._actor(db, actor)["kind"] != "human":
            raise Refusal("FORBIDDEN", "Picture stars belong to the signed-in reader")
        if (set(target) != {"topic_id", "message_id", "attachment_id"} or set(args) != {"starred"}
                or type(args["starred"]) is not bool):
            raise Refusal("INVALID_ARGUMENT", "Choose a picture and whether it is starred")
        topic = self._topic(db, actor, target["topic_id"])["id"]
        picture = _identifier(target["message_id"]), _identifier(target["attachment_id"])
        key = _key(actor, topic)
        seq, stars = _index(db, key)
        item = _picture(db, actor, topic, picture)
        if not item or (item.get("removal") and (args["starred"] or picture not in stars)):
            raise Refusal("FORBIDDEN", "No readable picture")
        state = _state(db, actor, topic, stars, picture)
        _revision(envelope["expected"], "star_revision", state["star_revision"])
        if args["starred"] == state["starred"]:
            return dict(target, changed=False, **state), []
        seq += 1
        if args["starred"]:
            if len(stars) >= MAX_STARS:
                # A moved message or removed attachment no longer has a row
                # to unstar. Reclaim a stale slot without resetting its fence.
                stale = next((old for old in reversed(stars) if not _picture(db, actor, topic, old)), None)
                if stale is None:
                    raise Refusal("IMAGE_STAR_LIMIT", "Unstar a picture in this topic before adding another.")
                del stars[stale]
                _write(db, _key(actor, topic, *stale), seq)
            stars = {picture: seq, **stars}
            db.execute("DELETE FROM metadata WHERE key=?", (_key(actor, topic, *picture),))
        else:
            del stars[picture]
            _write(db, _key(actor, topic, *picture), seq)
        _write(db, key, [seq, [[mid, aid, star] for (mid, aid), star in stars.items()]])
        self._change(db, "actor", actor, "image_star", topic, seq)
        return dict(target, changed=True, starred=args["starred"], star_revision=seq), [
            {"kind": "image_star", "id": topic, "version": seq}]

    def _view_image_stars(self, db, actor, args):
        topic = self._topic(db, actor, args.get("topic_id"))["id"]
        limit = _page_size(args)
        cursor = args.get("cursor", 2 ** 63 - 1)
        if type(cursor) is not int or cursor < 0:
            raise Refusal("INVALID_ARGUMENT", "Invalid picture star cursor")
        _, stars = _index(db, _key(actor, topic))
        rows = []
        for picture, star in stars.items():
            if star >= cursor:
                continue
            item = _picture(db, actor, topic, picture)
            if item:
                rows.append(dict(item, star=star, starred=True, star_revision=star))
            if len(rows) > limit:
                break
        image_dimensions.measure_page(db, rows[:limit])
        return _bounded_page({"instance_id": self.instance_id}, rows, limit, lambda row: row, "star")
