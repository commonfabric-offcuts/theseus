from __future__ import annotations

"""Fence people access on an unpublished database copy."""

from .recovery_io import require


TABLES = {"person_sessions", "person_passkeys", "person_setup_links", "person_challenges"}


def has_people_records(db, *, allow_absent=False):
    names = {(name, kind) for name, kind in db.execute("SELECT name,type FROM sqlite_master WHERE name IN "
                                                        "('person_sessions','person_passkeys','person_setup_links','person_challenges')")}
    if not names and allow_absent:
        return False
    require(names == {(name, "table") for name in TABLES}, "CANDIDATE_INVALID")
    return True


def fence_people_access(db, now, reason, *, allow_absent=False):
    """Apply the fence in the caller's transaction. Report only counts."""
    require(db.in_transaction, "CANDIDATE_INVALID")
    if not has_people_records(db, allow_absent=allow_absent):
        return {"sessions_ended": 0, "passkeys_suspended": 0, "links_dropped": 0, "challenges_dropped": 0}
    sessions = db.execute("UPDATE person_sessions SET ended_ms=max(created_ms,?),end_reason=? WHERE ended_ms IS NULL",
                          (now, reason)).rowcount
    passkeys = db.execute("UPDATE person_passkeys SET suspended_ms=max(added_ms,?) WHERE suspended_ms IS NULL", (now,)).rowcount
    challenges = db.execute("DELETE FROM person_challenges").rowcount
    links = db.execute("DELETE FROM person_setup_links").rowcount
    return {"sessions_ended": sessions, "passkeys_suspended": passkeys, "links_dropped": links,
            "challenges_dropped": challenges}


def require_people_fenced(db):
    has_people_records(db)
    require(not db.execute("SELECT EXISTS(SELECT 1 FROM person_sessions WHERE ended_ms IS NULL) "
                           "OR EXISTS(SELECT 1 FROM person_passkeys WHERE suspended_ms IS NULL) "
                           "OR EXISTS(SELECT 1 FROM person_setup_links) OR EXISTS(SELECT 1 FROM person_challenges)").fetchone()[0],
            "CANDIDATE_INVALID")
