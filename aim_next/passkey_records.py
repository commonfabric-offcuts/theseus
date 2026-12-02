from __future__ import annotations

"""Durable records for the people listener's passkey sign-in."""


PASSKEY_RECORDS_UP = [
    """CREATE TABLE person_passkeys (
        credential_id BLOB PRIMARY KEY NOT NULL CHECK(typeof(credential_id)='blob' AND length(credential_id) BETWEEN 1 AND 1023),
        person_id TEXT NOT NULL REFERENCES actors(id),
        user_handle BLOB NOT NULL CHECK(typeof(user_handle)='blob' AND length(user_handle) BETWEEN 1 AND 64),
        public_key BLOB NOT NULL CHECK(typeof(public_key)='blob' AND length(public_key)>0),
        sign_count INTEGER NOT NULL CHECK(typeof(sign_count)='integer' AND sign_count BETWEEN 0 AND 4294967295),
        seen_nonzero INTEGER NOT NULL CHECK(seen_nonzero IN (0,1) AND (sign_count=0 OR seen_nonzero=1)),
        rp_id TEXT NOT NULL CHECK(typeof(rp_id)='text' AND length(rp_id)>0),
        added_ms INTEGER NOT NULL CHECK(typeof(added_ms)='integer' AND added_ms>=0),
        last_used_ms INTEGER CHECK(last_used_ms IS NULL OR (typeof(last_used_ms)='integer' AND last_used_ms>=added_ms)),
        revoked_ms INTEGER CHECK(revoked_ms IS NULL OR (typeof(revoked_ms)='integer' AND revoked_ms>=added_ms)),
        suspended_ms INTEGER CHECK(suspended_ms IS NULL OR (typeof(suspended_ms)='integer' AND suspended_ms>=added_ms)),
        UNIQUE (credential_id,person_id)
    )""",
    "CREATE INDEX person_passkeys_by_person ON person_passkeys(person_id,rp_id)",
    """CREATE TABLE person_setup_links (
        id TEXT PRIMARY KEY NOT NULL CHECK(typeof(id)='text' AND length(id)>0),
        secret_digest BLOB NOT NULL CHECK(typeof(secret_digest)='blob' AND length(secret_digest)=32),
        person_id TEXT NOT NULL REFERENCES actors(id),
        created_by TEXT NOT NULL REFERENCES actors(id),
        expires_ms INTEGER NOT NULL CHECK(typeof(expires_ms)='integer' AND expires_ms>0),
        used_ms INTEGER CHECK(used_ms IS NULL OR (typeof(used_ms)='integer' AND used_ms>=0 AND used_ms<=expires_ms))
    )""",
    """CREATE TABLE person_sessions (
        id TEXT PRIMARY KEY NOT NULL CHECK(typeof(id)='text' AND length(id)>0),
        secret_digest BLOB NOT NULL CHECK(typeof(secret_digest)='blob' AND length(secret_digest)=32),
        person_id TEXT NOT NULL REFERENCES actors(id),
        credential_id BLOB NOT NULL,
        authority_id TEXT NOT NULL CHECK(typeof(authority_id)='text' AND length(authority_id)>0),
        authority_epoch TEXT NOT NULL CHECK(typeof(authority_epoch)='text' AND length(authority_epoch)>0),
        created_ms INTEGER NOT NULL CHECK(typeof(created_ms)='integer' AND created_ms>=0),
        last_used_ms INTEGER CHECK(last_used_ms IS NULL OR (typeof(last_used_ms)='integer' AND last_used_ms>=created_ms)),
        expires_ms INTEGER NOT NULL CHECK(typeof(expires_ms)='integer' AND expires_ms>created_ms),
        ended_ms INTEGER CHECK(ended_ms IS NULL OR (typeof(ended_ms)='integer' AND ended_ms>=created_ms)),
        end_reason TEXT CHECK(end_reason IS NULL OR (typeof(end_reason)='text' AND length(trim(end_reason))>0)),
        CHECK((ended_ms IS NULL)=(end_reason IS NULL)),
        FOREIGN KEY (credential_id,person_id) REFERENCES person_passkeys(credential_id,person_id)
    )""",
    "CREATE INDEX person_sessions_by_credential ON person_sessions(credential_id,person_id)",
    "CREATE INDEX person_sessions_by_person ON person_sessions(person_id)",
    """CREATE TABLE person_challenges (
        id TEXT PRIMARY KEY NOT NULL CHECK(typeof(id)='text' AND length(id)>0),
        challenge BLOB NOT NULL UNIQUE CHECK(typeof(challenge)='blob' AND length(challenge)=32),
        ceremony TEXT NOT NULL CHECK(ceremony IN ('setup','sign-in')),
        origin TEXT NOT NULL CHECK(typeof(origin)='text' AND length(origin)>0),
        rp_id TEXT NOT NULL CHECK(typeof(rp_id)='text' AND length(rp_id)>0),
        setup_link_id TEXT REFERENCES person_setup_links(id),
        person_id TEXT REFERENCES actors(id),
        expires_ms INTEGER NOT NULL CHECK(typeof(expires_ms)='integer' AND expires_ms>0),
        used_ms INTEGER CHECK(used_ms IS NULL OR (typeof(used_ms)='integer' AND used_ms>=0 AND used_ms<=expires_ms)),
        CHECK((ceremony='setup' AND setup_link_id IS NOT NULL AND person_id IS NULL)
              OR (ceremony='sign-in' AND setup_link_id IS NULL AND person_id IS NOT NULL))
    )""",
]

# Identity and ceremony bindings stay fixed after issue. Writers advance the
# lifecycle fields on the original credential, link, session or challenge.
for table, fields, history in (
    ("person_passkeys", "credential_id person_id user_handle public_key rp_id added_ms", "NEW.seen_nonzero < OLD.seen_nonzero"),
    ("person_setup_links", "id secret_digest person_id created_by", "OLD.used_ms IS NOT NULL AND NEW.used_ms IS NOT OLD.used_ms"),
    ("person_sessions", "id secret_digest person_id credential_id authority_id authority_epoch created_ms", None),
    ("person_challenges", "id challenge ceremony origin rp_id setup_link_id person_id", "OLD.used_ms IS NOT NULL AND NEW.used_ms IS NOT OLD.used_ms"),
):
    changes = [f"NEW.{field} IS NOT OLD.{field}" for field in fields.split()]
    if history:
        changes.append(f"({history})")
    PASSKEY_RECORDS_UP.append(
        f"CREATE TRIGGER {table}_binding BEFORE UPDATE ON {table} WHEN " + " OR ".join(changes) +
        " BEGIN SELECT RAISE(ABORT,'Passkey record binding is fixed'); END"
    )

for table, identity in (
    ("person_passkeys", "credential_id=NEW.credential_id"),
    ("person_setup_links", "id=NEW.id"),
    ("person_sessions", "id=NEW.id"),
    ("person_challenges", "id=NEW.id OR challenge=NEW.challenge"),
):
    PASSKEY_RECORDS_UP.append(
        f"CREATE TRIGGER {table}_already_issued BEFORE INSERT ON {table} "
        f"WHEN EXISTS (SELECT 1 FROM {table} WHERE {identity}) "
        "BEGIN SELECT RAISE(ABORT,'Passkey record was already issued'); END"
    )

# Session ownership follows its credential through the composite foreign key.
for table in ("person_passkeys", "person_setup_links", "person_challenges"):
    PASSKEY_RECORDS_UP.append(
        f"CREATE TRIGGER {table}_human_insert BEFORE INSERT ON {table} "
        "WHEN NEW.person_id IS NOT NULL AND NOT EXISTS "
        "(SELECT 1 FROM actors WHERE id=NEW.person_id AND kind='human') "
        "BEGIN SELECT RAISE(ABORT,'Passkey records require a person'); END"
    )

PASSKEY_RECORDS_DOWN = (
    "DROP TABLE person_challenges",
    "DROP TABLE person_sessions",
    "DROP TABLE person_setup_links",
    "DROP TABLE person_passkeys",
)
# A terminal or suspended row still identifies a credential/session that was
# issued. Only setup links and challenges can be discarded on rollback.
PASSKEY_RECORDS_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM person_passkeys) OR EXISTS (SELECT 1 FROM person_sessions)"
