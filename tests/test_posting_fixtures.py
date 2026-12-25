from __future__ import annotations

"""Public posting inputs shared by tests of pieces and waiting questions."""


def create_piece_topic(self):
    """ReaderCase opening for tests that build their first piece in t1."""
    from test_build_topics import BuildTopicsCase

    self.workspace()
    return BuildTopicsCase.topic(self, "t1", "Topic")


def choices(text, people=("owner",), options=("Yes", "No"), *, cover=None):
    """Offer each person the same choices, on the current cover for replies."""
    return {
        "root_id": cover["root_id"] if cover else None,
        "cover_revision": cover["cover_revision"] if cover else 0,
        "questions": [{"actor_id": who, "text": text, "options": list(options), "default": options[0], "reason": None}
                      for who in people],
    }


def permission(text):
    """The go-ahead control supplies the permission choices."""
    return {"root_id": None, "cover_revision": 0, "questions": [
        {"actor_id": "owner", "text": text, "options": [], "default": None,
         "reason": "This action needs the owner's permission."}]}
