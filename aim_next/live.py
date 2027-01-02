from __future__ import annotations

from concurrent.futures import Future
import os
from pathlib import Path
import sqlite3
import threading

from .contract import StoreError
from .effects_watch import NativeWatch, WatchError
from .health import committed_browser_light
from .live_attention import LiveAttention
from .live_changes import LiveChanges
from .live_pages import LIVE_PAGE_LIMIT, LivePages, PageSignal
from . import delivery, request_trace
from .passkey_sign_in import SESSION_MAX_IDLE, require_person_session, session_refusal
from .store import StoreOpenError, _connect


# The longest busy wait SQLite takes (milliseconds): the feed's read waits out
# a writer's lock for as long as the writer holds it.
LOCK_WAIT_MS = 2 ** 31 - 1


def person_snapshot(store, person, attention, changes=None):
    """Authorize the session and read its private counters in one snapshot."""
    def read(db):
        session = require_person_session(db, store.binding, person.cookie, delivery._now_ms())
        if ((session['person_id'], session['id']) != (person.person_id, person.session_id)
                or attention.actor != session['person_id']):
            raise session_refusal()
        outcome_key = 'outcome_list:' + person.person_id
        read_key = 'browser_read_seq:' + person.person_id
        values = dict(db.execute("SELECT key,value FROM metadata WHERE key IN "
                                 "('commit_seq','health_light',?,?)", (outcome_key, read_key)))
        seq = int(values['commit_seq'])
        last_used = session['last_used_ms'] if session['last_used_ms'] is not None else session['created_ms']
        expires = min(session['expires_ms'], last_used + SESSION_MAX_IDLE)
        light, browser_versions = _light(values.get('health_light'), seq, values.get(read_key, '0'))
        # The authorized read may have overtaken the wake. Never use an old
        # window with newer permissions. Attention checks its own gap separately.
        window = changes if changes is not None and changes.seq == seq else LiveChanges(db, None)
        changed = window.for_reader(db, session['person_id'])
        signal = PageSignal(seq, light, values.get(outcome_key, '0'), browser_versions,
                            attention.read(db, window), changed)
        return seq, signal, expires

    try:
        return store._passkey_read(read)
    except sqlite3.OperationalError as error:
        if any(word in str(error).lower() for word in ('locked', 'busy')):
            raise StoreOpenError('DATABASE_BUSY', 'The selected instance is busy', retryable=True) from error
        raise


class LiveFeed:
    """Announces each new commit to the browser streams that are open.

    One thread waits on the database and its transient WAL. After a hint
    the thread reads commit_seq and wakes streams when the number moved.
    A write hint can arrive before commit. In WAL mode Core also signals
    after the new snapshot becomes readable. A
    stream carries that number with the committed light, private reader
    counters and invalidation hints. Records still come from authorized views.
    Core keeps what is red with every commit (metadata health_light). The
    thread reads it in the same transaction as the number, and the stream sends
    it only when its seq is that number, so it is never an answer from an
    older commit. Every page can read what is red (the health_light view), so
    this shows nobody anything new either.

    The thread's first act is to read the current number, so a writer that
    holds its lock while the server starts delays the first message rather
    than keeping the feed from starting; until then a stream waits.

    Each read waits for the lock in SQLite's own busy wait, on one
    connection, however long a writer holds it. Nothing ends that wait
    early (sqlite3_interrupt does not reach it), so stopping does not wait
    for it: the streams end at once, and the thread closes the watch and
    the stop pipe itself once the lock goes.

    The feed ends, and says why, when the database or the authority anchor is
    moved, when the commit number cannot be read, or when the server stops.

    With each read it also learns which process Core records as the running
    agent runner, and asks the kernel for that process's exit event. When the
    process ends, or is already gone when first seen, it calls runner_gone(pid)
    from this thread, so whoever must be told that wakes stopped is told at
    once, with no clock involved. Core decides whether that pid still held the
    role. An exit is acted on by the read that follows it, so a commit that
    came with it (the runner's own clean stop) is seen first. runner_gone
    returns whether Core answered; when it did not (a writer held the lock past
    the store's wait), the pid is forgotten, and the read after the next commit
    finds it still recorded as running, and gone, and says so again.

    Some changes to what is red come with no act and no commit: a hung
    runner's process lives, so it has no exit event, and its lease running
    out is the one sign; a stop that no runner follows is told once it has
    lasted (health.py). Core keeps the next such moment (metadata
    health_due), the same read learns it, and the thread's wait lasts no
    longer than that. When it comes with no commit first, it calls
    health_due(due_ms), and Core settles what is red on a commit of its own,
    so the team is told and every page reads it. Any act that moves the
    moment is a commit, so the read after it moves the wait with it.
    health_due returns Core's status, or None when Core could not be told;
    then, as with an exit, the read after the next commit asks again.
    "early" (this clock and Core's disagree by a moment) waits again for the
    same moment.
    """

    def __init__(self, db_path, companions=(), max_streams=LIVE_PAGE_LIMIT, runner_gone=None, health_due=None, actor=None):
        self.db_path = Path(db_path)
        self.lock = threading.Lock()
        self.slots = threading.BoundedSemaphore(max_streams)
        self.wakers = {}  # read end -> (write end, uses a page slot)
        self.session_reads = {}  # current commit only, one per already authenticated session
        # Stagger distinct sessions on a commit so they can reuse the HTTP
        # pool's warm handles. Keep this separate from foreground sign-ins.
        self.commit_reads = threading.BoundedSemaphore(4)
        self.seq = None  # until the thread's first read
        self.light = None  # what is red at self.seq, or None when Core kept none for it
        self.actor = actor
        self.reader = LiveAttention(actor) if actor else None
        self.changes = self.signal = None
        self.browser_versions = None
        self.ended = None
        self.stopped = False
        self.reading = False  # the thread is in a read that may wait on a writer's lock
        self.detached = False  # stop() left the thread to close what it holds
        self.runner_gone = runner_gone
        self.runner_pid = None  # the runner process whose exit this feed asked the kernel for
        self.health_due = health_due
        self.due_told = None  # the moment Core has been asked to settle
        # Publish before watching the directory so startup cannot itself
        # look like a WAL creation to the feed's first wait.
        self.pages = LivePages(self.db_path, max_streams)
        self.stop_read, self.stop_write = os.pipe()
        self.watch = None
        try:
            self.watch = NativeWatch(self.db_path, companions, signals=False)
            self.watch.watch_reader(self.stop_read)
        except BaseException:
            self._close_watch()
            self._close_pipe()
            raise
        self.thread = threading.Thread(target=self._run, name="theseus-live-feed", daemon=True)
        self.thread.start()

    def _read_seq(self):
        from .owner_wait_notices import DUE_KEY as owner_wait_due_key
        from .wiki_dossiers import DONE_NOTICE_DUE

        # A hint can precede commit. WAL permits the previous snapshot
        # during the write. The post-commit hint prompts a fresh read.
        # The connection is the store's own (read-write, with its durability
        # settings), kept from SQL writes by query_only. It is not read-only:
        # Apple's SQLite fails a writer's lock with "disk I/O error" while a
        # read-only connection in the same process holds a shared lock. And it
        # may still write: if another process died mid-commit, the first reader
        # rolls its journal back, and does so with the store's full sync.
        db, _ = request_trace.connect(_connect, 'live/commit_sequence', self.db_path, LOCK_WAIT_MS)
        try:
            db.execute("PRAGMA query_only=ON")
            # Keep the number, the light and the reader's counters in one
            # read transaction, including when a CLI commits during the read.
            db.execute("BEGIN")
            outcome_key = 'outcome_list:' + (self.actor or '')
            read_key = 'browser_read_seq:' + (self.actor or '')
            values = dict(db.execute("SELECT key,value FROM metadata WHERE key IN "
                                     "('commit_seq','health_due','health_light',?,?,?,?)",
                                     (outcome_key, read_key, owner_wait_due_key, DONE_NOTICE_DUE)))
            row = values.get("commit_seq")
            if not isinstance(row, str) or not row.isascii() or not row.isdigit():
                raise ValueError("commit_seq is unreadable")
            seq = int(row)
            light, browser_versions = _light(values.get("health_light"), seq, values.get(read_key, '0'))
            changes, signal = self.changes, self.signal
            if seq != self.seq:
                unchanged = (browser_versions is not None and self.browser_versions is not None
                             and browser_versions['content'] == self.browser_versions['content'])
                changes = LiveChanges(db, changes.through if changes else None, self.seq, seq,
                                      content_unchanged=unchanged)
                signal = PageSignal(seq, light, values.get(outcome_key, '0'), browser_versions,
                                    self.reader.read(db, changes) if self.reader else None,
                                    changes.for_reader(db, self.actor) if self.reader else None)
            runner = db.execute("SELECT runner_pid FROM runner_state WHERE id=1 AND state='running'").fetchone()
        finally:
            db.close()
        moments = (values.get("health_due"), values.get(owner_wait_due_key), values.get(DONE_NOTICE_DUE))
        due = min((int(moment) for moment in moments
                   if isinstance(moment, str) and moment.isascii() and moment.isdigit()), default=None)
        return seq, runner[0] if runner else None, due, light, browser_versions, changes, signal

    def _settled_seq(self):
        """Read the current snapshot, or return None when stopping.

        The read waits on the writer's lock for as long as it is held, so the
        feed never ends, or fails to start, because a commit was slow.
        Releasing a lock writes nothing to watch, so this read is what sees it go."""
        with self.lock:
            if self.stopped:
                return None
            self.reading = True
        try:
            read = self._read_seq()
        finally:
            with self.lock:
                self.reading = False
                stopped = self.stopped
        return None if stopped else read

    def _run(self):
        reason = "stopped"
        try:
            # The watch is open before this first read, so no commit falls between them.
            dirty, due, retry_at = True, None, None
            while True:
                if dirty:
                    read = self._settled_seq()
                    if read is None:
                        break
                    seq, runner, due, light, browser_versions, changes, signal = read
                    with self.lock:
                        if seq != self.seq:
                            self.seq, self.light, self.browser_versions = seq, light, browser_versions
                            self.changes, self.signal = changes, signal
                            self._wake_all()
                    if not self._watch_runner(runner):
                        break
                    if self.health_due is None or due == self.due_told:
                        due = None
                    retry_at = None
                wake_at = retry_at if retry_at is not None else due
                result = self.watch.wait(self._until(wake_at))
                if self.stop_read in result["readable"]:
                    break
                if self.watch.companion_moved:
                    reason = "binding_changed"
                    break
                exited = self.runner_pid in result["exited"]
                if exited:
                    self.runner_pid = None
                dirty = result["dirty"] or exited
                if not dirty and wake_at is not None and delivery._now_ms() >= wake_at:
                    retry_at = None
                    told = self._due_came(due)
                    if told is False:
                        break
                    if told == "untold":
                        retry_at = delivery._now_ms() + 1000
                    elif told != "early":
                        due = None
        except WatchError:
            reason = "database_moved"
        except (sqlite3.Error, StoreError, ValueError, OSError):
            reason = "unconfirmed"
        finally:
            with self.lock:
                if self.ended is None:
                    self.ended = reason
                self._wake_all()
                detached = self.detached
            self._close_watch()
            if detached:
                self._close_pipe()

    def _watch_runner(self, pid):
        """Ask for the exit event of a runner process not yet watched; False if the feed is stopping.

        A runner no longer running (stopped, paused, or its end already
        recorded) is forgotten: its process's end says nothing new."""
        if self.runner_gone is None or pid == self.runner_pid:
            return True
        self.runner_pid = pid
        if pid is None:
            return True
        try:
            if self.watch.watch_process(pid):
                return True
        except WatchError:
            # The kernel will not report this process's exit (another user's
            # runner): its end is known when its lease runs out, as before.
            return True
        return self._runner_ended(pid)

    @staticmethod
    def _until(due):
        """How long the thread's wait may last: until Core's moment, within NativeWatch's bound; None waits with no end."""
        if due is None:
            return None
        return min(60, max(0, due - delivery._now_ms() + 1) / 1000.0)

    def _due_came(self, due):
        """Ask Core to settle what is red at its moment: Core's status, "untold" when it could not be told, False if the feed is stopping."""
        with self.lock:
            if self.stopped:
                return False
            self.reading = True
        try:
            status = self.health_due(due)
        finally:
            with self.lock:
                self.reading = False
                stopped = self.stopped
        if stopped:
            return False
        if status not in (None, "early"):
            self.due_told = due
        return status if status is not None else "untold"

    def _runner_ended(self, pid):
        """Say the runner process ended; False if the feed is stopping. The call may wait on a writer's lock."""
        with self.lock:
            if self.stopped:
                return False
            self.reading = True
        try:
            answered = self.runner_gone(pid)
        finally:
            with self.lock:
                self.reading = False
                stopped = self.stopped
        if not answered:
            self.runner_pid = None
        return not stopped

    def _wake_all(self):
        self.session_reads.clear()
        for waker, _ in self.wakers.values():
            try:
                os.write(waker, b"!")
            except (BlockingIOError, BrokenPipeError):
                # A full pipe already wakes its stream; a closed one is leaving.
                pass

    def _close_watch(self):
        if self.watch is not None:
            watch, self.watch = self.watch, None
            watch.unwatch_reader(self.stop_read)
            watch.close()

    def _close_pipe(self):
        os.close(self.stop_read)
        os.close(self.stop_write)

    def state(self):
        """(latest commit number or None before the first read, why the feed ended or None)."""
        with self.lock:
            return self.seq, self.ended

    def snapshot(self):
        """(latest commit number, what is red at it or None, why the feed ended or None), read together."""
        with self.lock:
            return self.seq, self.light, self.ended

    def commit_snapshot(self):
        """One commit, its shared change window and the local reader's signal."""
        with self.lock:
            return self.seq, self.changes, self.signal, self.ended

    def session_snapshot(self, seq, person, reader, read):
        """Share the authorized snapshot for one commit wake, never a connection or cookie."""
        key = person.person_id, person.session_id
        with self.lock:
            if self.ended:
                raise session_refusal()
            current = self.seq == seq
            if current:
                pending = self.session_reads.get(key)
                if pending is None:
                    self.session_reads[key] = first = Future()
        # Neither a database read nor a wait for another stream holds the feed lock.
        if not current:
            return read()
        if pending is None:
            shared = None
            try:
                # A stalled group must not block the rest of the sessions.
                # A timeout skips only the wait, never authorization.
                admitted = self.commit_reads.acquire(timeout=.1)
                try:
                    result = read()
                finally:
                    if admitted:
                        self.commit_reads.release()
                if result[0] == seq:
                    shared = result, reader.expires
                return result
            finally:
                # An error or a newer snapshot authorizes no other stream.
                first.set_result(shared)
        shared = pending.result()
        with self.lock:
            if self.ended:
                raise session_refusal()
            current = self.session_reads.get(key) is pending
        if current and shared is not None:
            result, snooze = shared
            now = delivery._now_ms()
            if now < result[-1] and (snooze is None or now < snooze):
                return result
        return read()

    def subscribe(self, *, page=True):
        """A descriptor that becomes readable on each new commit and when the feed ends,
        or None when every page slot is taken. Outside-agent waits have
        their own four-watch limit on their separate listener."""
        if page and not self.slots.acquire(blocking=False):
            return None
        try:
            read, write = os.pipe()
        except OSError:
            if page:
                self.slots.release()
            raise
        try:
            os.set_blocking(write, False)
        except OSError:
            os.close(read)
            os.close(write)
            if page:
                self.slots.release()
            raise
        # Serialize count changes, but never do Health I/O under the commit lock.
        with self.pages.lock:
            with self.lock:
                self.wakers[read] = write, page
                if self.ended is not None:
                    os.write(write, b"!")
            if page and not self.stopped:
                self.pages.publish(self.pages.active + 1)
        return read

    def unsubscribe(self, read):
        with self.pages.lock:
            with self.lock:
                write, page = self.wakers.pop(read)
            os.close(read)
            os.close(write)
            if page:
                self.slots.release()
                if not self.stopped:
                    self.pages.publish(self.pages.active - 1)

    def stop(self):
        """End the feed and every stream.

        The thread is joined, and the stop pipe stays open until it is, unless
        it is in a read that a writer's lock may hold: then the streams end
        now, and the thread closes the watch and the pipe when that read returns."""
        with self.lock:
            if self.stopped:
                return
            self.stopped = True
            self.detached = self.reading
            if self.detached:
                self.ended = "stopped"
                self._wake_all()
        # Finish any count publication before returning. An old handler
        # disconnecting later must not overwrite a restarted server's count.
        with self.pages.lock:
            if self.pages.active:
                self.pages.publish(0)
        if self.detached:
            return
        os.write(self.stop_write, b"!")
        self.thread.join()
        self._close_pipe()


def _light(text, seq, reading):
    """The commit's red lights and optional browser refresh stamps from Core's kept value."""
    light, content, for_you = committed_browser_light(text, seq)
    versions = None
    if (content is not None and isinstance(reading, str)
            and len(reading) <= 19 and reading.isascii() and reading.isdigit() and int(reading) <= seq):
        versions = {"content": content, "reading": int(reading)}
        if for_you is not None:
            versions["for_you"] = for_you
    return light, versions
