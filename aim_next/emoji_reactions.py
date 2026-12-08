from __future__ import annotations

from .contract import Refusal
from .emoji_data import ALTERNATES, QUALIFIED


EMOJI_UP = (
    "CREATE TABLE message_emoji_reactions (message_id TEXT NOT NULL REFERENCES messages(id), "
    "emoji TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES actors(id), at_ms INTEGER NOT NULL, "
    "revision INTEGER NOT NULL CHECK(revision>0), PRIMARY KEY(message_id,emoji,actor_id)) WITHOUT ROWID",
    "CREATE INDEX active_emoji ON message_emoji_reactions(emoji,message_id) WHERE revision%2=1",
)
EMOJI_DOWN = ("DROP TABLE message_emoji_reactions",)
EMOJI_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM message_emoji_reactions)"

_qualified = {emoji.replace("\ufe0f", ""): emoji for emoji in QUALIFIED}
EMOJI = {emoji: emoji for emoji in QUALIFIED}
EMOJI.update((emoji, _qualified[emoji.replace("\ufe0f", "")]) for emoji in ALTERNATES)


def normalize_emoji(value):
    emoji = EMOJI.get(value.strip()) if isinstance(value, str) else None
    if emoji is None:
        raise Refusal("INVALID_ARGUMENT", "Choose one emoji")
    return emoji
