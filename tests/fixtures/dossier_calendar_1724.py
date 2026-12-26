"""Create a legacy undated message for the native Calendar test."""

from contextlib import closing
from pathlib import Path
import sqlite3
import sys


def clear_send_time(fixture_temp, message_id):
    # The harness creates a private TMPDIR for exactly one HTTP fixture.
    database, = Path(fixture_temp).glob("aim-ux-http-*/instance.sqlite3")
    with closing(sqlite3.connect(database.as_uri() + "?mode=rw", uri=True)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        trigger, = db.execute(
            "SELECT sql FROM sqlite_master WHERE name = 'immutable_messages_update'"
        ).fetchone()
        db.execute("DROP TRIGGER immutable_messages_update")
        updated = db.execute("UPDATE messages SET sent_ms = NULL WHERE id = ?", (message_id,))
        assert updated.rowcount == 1, "Unknown fixture message"
        db.execute(trigger)


if __name__ == "__main__":
    clear_send_time(*sys.argv[1:])
