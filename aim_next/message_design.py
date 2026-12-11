"""Optional, independently revised presentation for a public dossier opening."""
from __future__ import annotations

import json
import re

from .contract import Refusal, _json
from .stacks import StackRoots


DESIGN_UP = (
    "CREATE TABLE message_designs (message_id TEXT NOT NULL REFERENCES messages(id), "
    "revision INTEGER NOT NULL CHECK(revision>0), author_id TEXT NOT NULL REFERENCES actors(id), "
    "operation_id TEXT NOT NULL, record TEXT CHECK(record IS NULL OR json_valid(record)), "
    "designed_ms INTEGER NOT NULL, PRIMARY KEY(message_id,revision), "
    "UNIQUE(author_id,operation_id)) WITHOUT ROWID",
    "CREATE TRIGGER immutable_message_design_update BEFORE UPDATE ON message_designs "
    "BEGIN SELECT RAISE(ABORT, 'immutable message design'); END",
    "CREATE TRIGGER immutable_message_design_delete BEFORE DELETE ON message_designs "
    "BEGIN SELECT RAISE(ABORT, 'immutable message design'); END",
)
DESIGN_DOWN = ("DROP TABLE message_designs",)
DESIGN_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM message_designs)"

FACES = {
    "broadsheet": ("playfair-display", "dm-serif-display"),
    "poster": ("anton",),
    "clipping": ("caveat",),
    "editorial": ("fraunces", "playfair-display"),
    "swiss": ("archivo-black",),
    "night": ("dm-serif-display", "playfair-display"),
    "riso": ("archivo-black", "anton"),
    "telegram": ("special-elite",),
}
FIELDS = {"family", "palette", "face", "crop", "loudness", "seed"}
COLORS = {"ground", "ink", "accent"}
HEX_COLOR = re.compile(r"#[0-9A-Fa-f]{6}")
SAFE_INTEGER = 2**53 - 1


def validated(record):
    if record is None:
        return None
    if not isinstance(record, dict) or set(record) != FIELDS:
        raise Refusal("INVALID_ARGUMENT", "A design needs family, palette, face, crop, loudness and seed")
    family = record["family"]
    if not isinstance(family, str) or family not in FACES or record["face"] not in FACES[family]:
        raise Refusal("INVALID_ARGUMENT", "Choose a design family and one of its heading faces")
    palette = record["palette"]
    if (not isinstance(palette, dict) or set(palette) != COLORS
            or any(not isinstance(color, str) or not HEX_COLOR.fullmatch(color) for color in palette.values())):
        raise Refusal("INVALID_ARGUMENT", "A design palette needs ground, ink and accent hex colors")
    if (record["crop"] not in ("whole", "photo", "headline")
            or type(record["loudness"]) is not int or record["loudness"] not in range(3)
            or type(record["seed"]) is not int or not -SAFE_INTEGER <= record["seed"] <= SAFE_INTEGER):
        raise Refusal("INVALID_ARGUMENT", "Choose a crop, an integer loudness from 0 to 2 and a safe integer seed")
    return record


def require_opening(db, topic_kind, addressees, *, reply, private, delegated):
    if delegated:
        raise Refusal("FORBIDDEN", "Only the author can set this message’s design")
    if topic_kind != "topic" or reply or private:
        raise Refusal("INVALID_ARGUMENT", "Only a public dossier opening can carry a design")
    if not db.execute("SELECT 1 FROM json_each(?) names CROSS JOIN actors a ON a.id=names.value "
                      "WHERE a.kind='human' LIMIT 1", (_json(addressees),)).fetchone():
        raise Refusal("INVALID_ARGUMENT", "A designed opening must address at least one person")


def require_message(db, topic, message):
    opening = db.execute("SELECT reply_to,addressees FROM messages WHERE id=?", (message["id"],)).fetchone()
    reply = opening["reply_to"] is not None or StackRoots(db, message["author_id"]).root(message["id"]) != message["id"]
    require_opening(db, topic["kind"], json.loads(opening["addressees"]), reply=reply,
                    private=message["private_to"] is not None, delegated=False)


def append(db, message, revision, author, operation, record, now):
    db.execute("INSERT INTO message_designs VALUES (?,?,?,?,?,?)",
               (message, revision, author, operation, _json(record) if record is not None else None, now))


def latest(db, ids):
    if not ids:
        return {}
    rows = db.execute("SELECT designs.message_id,designs.revision,designs.record "
                      "FROM json_each(?) ids CROSS JOIN message_designs designs "
                      "ON designs.message_id=ids.value AND designs.revision=("
                      "SELECT revision FROM message_designs WHERE message_id=ids.value ORDER BY revision DESC LIMIT 1) "
                      "WHERE NOT EXISTS (SELECT 1 FROM message_removals WHERE message_id=ids.value) "
                      "AND NOT EXISTS (SELECT 1 FROM message_withdrawals WHERE message_id=ids.value)", (_json(ids),))
    return {row["message_id"]: (row["revision"], json.loads(row["record"]) if row["record"] is not None else None)
            for row in rows}
