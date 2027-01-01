from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from copy import copy
from functools import partial
import json
import os
from pathlib import Path
import secrets
import sqlite3
from time import time_ns
import uuid
from typing import Any


from .contract import HOSTED_JSON_FRAME_BYTES, ACTOR_SEAT_ENDED, LIMITS, Refusal, StoreError, manages_topic, organises, topic_management_roles, _json, _identifier, _body, _bounded_page, _page_size, _prefix, _revision
from .data_subjects import register_answer_words
from . import journal, read_connections
from .database_contention import WriteHold
from .schedule_definitions import ScheduleDefinitions, SCHEDULE_UP
from .drafts import Drafts, DRAFT_SCHEMA
from .query_links import InternalLinks
from .openings import Openings, OPENING_SCHEMA
from .conversation import Conversation, CONVERSATION_SCHEMA, MESSAGE_INTENT_SCHEMA, MESSAGE_TIME_SCHEMA, WRITTEN_SCHEMA
from .validation import COMMANDS, PEOPLE_COMMANDS, _command_envelope, _view_arguments
from .authority import Authority, AuthorityError, prepare_authority, publish_initial
from .delivery import Delivery, DELIVERY_SCHEMA, DELIVERY_TOPIC_FRESH, DIRECTED_DELIVERY_FRESH, _now_ms
from . import agent_prose, ask_guidance, initialization, request_trace, runner_faults
from .runner import Runner, RUNNER_SCHEMA, HOSTED_SCHEMA, TOOL_USAGE_UP
from .operation_records import OPERATION_ACTOR_TIME_UP, OPERATION_TIME_UP, operation_fingerprint, record_operation
from .memory import MEMORY_ACTION_SCHEMA, Memory, MEMORY_DRAFT_SCHEMA, MEMORY_READ_SCHEMA, MEMORY_SCHEMA
from .memory_transfer import MEMORY_TRANSFER_SCHEMA
from .media import Media, MEDIA_SCHEMA
from . import media_removal
from .onboarding import Onboarding
from .mention_reach import MentionReach
from .route_pins import RoutePins
from .hosted_control import HostedControl
from .hosted_prompts import HostedPrompts
from .assessments import Assessments
from .changes import Changes
from .topic_state import ACTIVITY_SCHEMA, ASK_WAIT_SCHEMA, TopicState, TOPIC_STATE_SCHEMA, WAITING_ORDER_SCHEMA, derived_conversation, order_cursor, order_position
from .work import OTHERS_SCHEMA, TURN_ACTIVITY_BACKFILL, WORK_SCHEMA, work_by_topic
from .marks import Marks, MARK_SCHEMA
from .colors import Colors, COLOR_SCHEMA, AGENT_COLORS
from .outcome_colors import OutcomeColors, OUTCOME_COLOR_SCHEMA
from .responsibility import Responsibility, RESPONSIBILITY_SCHEMA
from .sources import Sources, SOURCE_SCHEMA
from .wake_health import WakeHealth, WAKE_HEALTH_SCHEMA
from .health import Health, HEALTH_SCHEMA, LIGHT_KEY
from .health_watchers import POST_ANSWER_UP, WATCHER_UP
from . import delivery as _delivery
from .releases import Releases, JUDGMENT_SCHEMA, RELEASE_SCHEMA, write_disk_freed, write_judgment, write_release
from .release_cards import ReleaseCards
from .outcome_light import OutcomeLight
from .whispers import WHISPER_SCHEMA, redact_topic
from .topic_preview import latest_by_topic
from .standing_conversation import StandingConversation, STANDING_SCHEMA
from .pipeline import Pipeline, PIPELINE_DECIDED_AGAIN_UP, PIPELINE_FACTS_SCHEMA, PIPELINE_SCHEMA, import_seed
from .checks import Checks, CHECKS_SCHEMA, PROBLEMS_SCHEMA, import_checks, record_checks
from .outcome_kind import OutcomeKind, KINDS_SCHEMA
from .outcome_end import ENDED, ENDS_SCHEMA, OutcomeEnd, end_view
from .outcome_rules import KIND_BEFORE_R21
from .reactions import Reactions, REACTION_SCHEMA
from .outline_order import OutlineOrder, ORDER_SCHEMA, TOPIC_POSITION_SCHEMA
from .rail_dimming import RailDimming, DIM_SCHEMA
from .unfollow import Unfollow
from .rail_counts import RailCounts
from . import coming_up
from .stacks import Stacks, ACT_TRASH, register_dossier_author
from .topic_pins import TopicPins
from .image_stars import ImageStars
from .topic_pulse import PULSE_UP, TopicPulse
from .outcome_pulse import OUTCOME_PULSE_UP, OutcomePulse
from .dossier_exchanges import EXCHANGE_UP
from .covers import Covers, COVER_WAIT_SCHEMA
from .cover_trial import CoverTrial, CheckStopped, stopped as cover_check_stopped
from .dossier_wakes import DossierWakes
from . import dossier_defaults
from .dossier_order import ORDER_SCHEMA as DOSSIER_ORDER_SCHEMA, STEADY_ORDER, dossier_rail_view, set_steady_order, steady_order
from .cover_refresh import CoverRefresh, WRITER_SCHEMA
from .dossier_move import DossierMove, IMAGE_EDIT_UP, MOVE_SCHEMA
from .dossier_tags import DossierTags, TAG_SCHEMA, RESOURCE_TAG_SCHEMA, TAG_COUNTS_UP
from .file_tags import FileTags, FILE_TAG_UP
from .page_tags import PageTags, PAGE_TAG_UP
from .dossier_batch import DossierBatch
from .dossier_selection import DossierSelection
from .ask_cover import AskCover, ASK_COVER_SCHEMA
from .source_item_covers import SOURCE_COVER_SCHEMA
from .blocking import Blocking, BLOCKS_SCHEMA
from .message_edit import MessageEdit, EDIT_ECHO_UP, EDIT_SESSION_UP, MESSAGE_EDIT_UP
from .invite import Invites, INVITATIONS_SCHEMA, name_key
from .tools_core import Tools, TOOLS_SCHEMA
from .tool_records import Records as ToolRecords
from .withdrawal import Withdrawal, WITHDRAWAL_SCHEMA
from .questions import Questions, QUESTION_SCHEMA
from .answer_delivery import AnswerDelivery, ANSWER_UP
from .action_performance import ActionPerformance, COMPLETION_SAMPLE_KINDS
from .refresh_delivery import RefreshDelivery, REQUEST_UP
from . import message_edit, removal
from .removal import Removal, REMOVAL_UP
from .piece_freeze import FREEZE_SCHEMA
from .hosted_seats import HostedSeats, SEAT_SCHEMA, END_SCHEMA
from .workspace_links import WorkspaceLinks, LINK_SCHEMA, LINK_TAG_UP
from .piece_clock import PieceClock, record_busy_lane
from .search import Search
from .search_index import SEARCH_FRESH
from .agent_prompts import AgentPrompts, PROMPT_SCHEMA
from .agent_roles import AgentRoles, OPERATE_UP, ROLE_SCHEMA
from .retirements import Retirements, RETIREMENT_UP
from . import delegation
from .delegation import DELEGATION_OPERATOR_UP, DELEGATION_UP, DelegatedActs
from .passkey_records import PASSKEY_RECORDS_UP
from .passkey_setup import PasskeySetup
from .passkey_sign_in import PasskeySessions, require_person_session, session_refusal
from .passkey_end import PasskeyEnd
from .people_admin import PeopleAdmin
from .outside_agents import OutsideAgents, records_for as outside_records, require_admission
from .message_links import MESSAGE_LINK_SCHEMA
from .emoji_reactions import EMOJI_UP
from .message_design import DESIGN_UP
from .topic_folders import FOLDER_SCHEMA, TopicFolders
from .knowledge import Knowledge, KNOWLEDGE_HISTORY_UP, KNOWLEDGE_UP
from .knowledge_pages import WikiPages, wiki_record_key
from .research_wikis import ResearchWikis
from .wiki_proposals import WikiProposals
from .knowledge_wiki import WIKI_PLACEMENT_INDEX_UP, WIKI_UP
from .wiki_records import WikiRecords
from .wiki_recording import command_actor as wiki_recording_actor
from .wiki_suggestions import WikiSuggestions
from .wiki_frame import WikiFrameViews
from .wiki_build import WikiBuild
from .wiki_views import WikiViews
from .wiki_pictures import WikiPictures
from .wiki_dossiers import WikiDossiers
from .knowledge_wiki_later import WIKI_LATER_UP
from .data_subjects import DataSubjectMessages
SCHEMA_VERSION = "108"
from .hosted_seats import HostedSeats, SEAT_SCHEMA, END_SCHEMA, TEMPLATE_SCHEMA, SETTINGS_SCHEMA



def commit_identity_intact(metadata):
    """Whether commit_seq and commit_id in this metadata are ones a store wrote."""
    sequence, commit_id = metadata.get("commit_seq"), metadata.get("commit_id")
    return (isinstance(sequence, str) and sequence.isascii() and sequence.isdigit()
            and len(sequence) <= 19 and int(sequence) < 9223372036854775807
            and isinstance(commit_id, str) and len(commit_id) == 32
            and all(c in "0123456789abcdef" for c in commit_id))


SCHEMA = [
    "CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    "CREATE TABLE actors (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1)",
    "CREATE TABLE workspaces (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES actors(id), title TEXT NOT NULL, purpose TEXT NOT NULL, coordinator_id TEXT REFERENCES actors(id), version INTEGER NOT NULL)",
    "CREATE TABLE workspace_members (workspace_id TEXT NOT NULL REFERENCES workspaces(id), actor_id TEXT NOT NULL REFERENCES actors(id), PRIMARY KEY(workspace_id,actor_id))",
    "CREATE INDEX actor_workspaces ON workspace_members(actor_id,workspace_id)",
    "CREATE TABLE topics (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), title TEXT NOT NULL, creator_id TEXT NOT NULL REFERENCES actors(id), version INTEGER NOT NULL)",
    "CREATE INDEX workspace_topics ON topics(workspace_id,id)",
    "CREATE TABLE operations (actor_id TEXT NOT NULL REFERENCES actors(id), id TEXT NOT NULL, fingerprint TEXT NOT NULL, kind TEXT NOT NULL, outcome TEXT NOT NULL, PRIMARY KEY(actor_id,id))",
    "CREATE TABLE changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL, resource_kind TEXT NOT NULL, resource_id TEXT NOT NULL, version INTEGER NOT NULL)",
    "CREATE INDEX scoped_changes ON changes(scope_kind,scope_id,seq)",
    "CREATE TRIGGER immutable_operations_update BEFORE UPDATE ON operations BEGIN SELECT RAISE(ABORT, 'immutable operation'); END",
    "CREATE TRIGGER immutable_operations_delete BEFORE DELETE ON operations BEGIN SELECT RAISE(ABORT, 'immutable operation'); END",
]


READ_BUSY_MS = 250
WRITE_BUSY_MS = 5000
_one_shot_cli = ContextVar("one_shot_cli", default=False)


@contextmanager
def cli_read_wait(*, one_shot=True):
    """Scope the longer wait to this invocation, including profile checks and readbacks."""
    token = _one_shot_cli.set(one_shot)
    try:
        yield
    finally:
        _one_shot_cli.reset(token)


def cli_direct_read(read, *args):
    """Give reads outside Store.view the same retryable SQLite busy result."""
    try:
        return read(*args)
    except sqlite3.OperationalError as error:
        if not runner_faults.busy(error):
            raise
        raise StoreOpenError("DATABASE_BUSY", "Read is temporarily unavailable", retryable=True) from error


def _data_version(db):
    row = db.execute("PRAGMA main.data_version").fetchone()
    return row[0] if row else None


def _reading(db, kind, marks):
    now = _delivery._now_ms()
    agent = kind == "agent"
    held = message_edit.held_ids(db, now) if agent else set()
    return message_edit.Reading(agent, now, held, secrets.token_hex(4), marking=marks)


def _write_wait(db):
    # A read may explicitly become a writer at the exposure boundary below.
    db.execute("PRAGMA busy_timeout=%d" % WRITE_BUSY_MS)
    if db.execute("PRAGMA busy_timeout").fetchone()[0] != WRITE_BUSY_MS:
        raise StoreError("The selected write lock wait is not active")
    if journal.preferred() == "wal":
        _limit_wal(db)


def _limit_wal(db):
    # Limit retained space at WAL reset to about one default checkpoint
    # (1,000 4 KiB pages). A transaction can still grow beyond this limit.
    limit = 4 * 1024 * 1024
    if db.execute("PRAGMA journal_size_limit=%d" % limit).fetchone()[0] != limit:
        raise StoreError("The selected WAL size limit is not active")


def _read_wait():
    return WRITE_BUSY_MS if _one_shot_cli.get() else READ_BUSY_MS


def _read_connect(path, *, fence, busy_ms=None):
    pool = read_connections.current.get()
    if pool is None or request_trace.configuration.get() is not None:
        if busy_ms is None:
            return _connect(path, fence=fence)
        return _connect(path, busy_ms=busy_ms, fence=fence)
    if busy_ms is None:
        busy_ms = _read_wait()
    return pool.checkout(_connect, path, fence, busy_ms, journal.preferred())


def _connect(path, busy_ms=None, *, write=False, initializing=False, migrating=False, fence=None, pooled=False):
    # Explicit rw prevents a typo from silently creating a second authority.
    # Connection owners choose the wait. The live feed has its own read wait.
    if write:
        busy_ms = WRITE_BUSY_MS
    elif busy_ms is None:
        busy_ms = _read_wait()
    uri = Path(path).absolute().as_uri() + "?mode=rw"
    # A view can upgrade to a writer. Check the bound pathname around open
    # and setup, including the PRAGMAs that can create WAL sidecars. These
    # are pathname checks, not an fstat of SQLite's private handle. The
    # caller still verifies the full binding inside the transaction.
    if fence is not None:
        fence.verify_database(path)
    trace = request_trace.configuration.get()
    if pooled:
        db = sqlite3.connect(uri, uri=True, isolation_level=None, timeout=busy_ms / 1000.0,
                             check_same_thread=False, factory=read_connections.Connection)
    elif trace is None:
        db = sqlite3.connect(uri, uri=True, isolation_level=None, timeout=busy_ms / 1000.0)
    else:
        destination, operation = trace
        opened = time_ns()
        db = sqlite3.connect(uri, uri=True, isolation_level=None, timeout=busy_ms / 1000.0,
                             factory=request_trace.Connection)
    try:
        if trace is not None:
            db.start_trace(destination, operation, opened)
        if fence is not None:
            fence.verify_database(path)
        db.row_factory = sqlite3.Row
        # The words helper's SQL function, on every connection (message_edit.py).
        message_edit.register(db)
        register_answer_words(db)
        clear_dossier_author = register_dossier_author(db)
        if pooled:
            db.clear_dossier_author = clear_dossier_author
        # Reused names and fresh textual mentions use the same Unicode comparison.
        db.create_function('actor_name_key', 1, name_key, deterministic=True)
        db.create_function('wiki_record_key', 1, wiki_record_key, deterministic=True)
        db.execute("PRAGMA synchronous=EXTRA")
        db.execute("PRAGMA fullfsync=ON")
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA busy_timeout=%d" % busy_ms)
        mode = journal.preferred()
        if initializing and mode == "wal":
            journal.select(db, mode)
        actual = {key: db.execute("PRAGMA " + key).fetchone()[0] for key in (
            "journal_mode", "synchronous", "fullfsync", "foreign_keys", "busy_timeout")}
        # Only the operator can inspect an older DELETE database on the
        # way to WAL. Normal opens check the file without changing it.
        if migrating and actual["journal_mode"] == "delete":
            mode = "delete"
        if actual != {"journal_mode": mode, "synchronous": 3, "fullfsync": 1,
                      "foreign_keys": 1, "busy_timeout": busy_ms}:
            raise StoreError("The selected durability settings are not active")
        if mode == "wal" and write:
            _limit_wal(db)
        if fence is not None:
            fence.verify_database(path)
        return db, actual
    except BaseException as error:
        # The caller never received this handle. Close it even on interruption;
        # a failed close explicitly preserves both failures, not a closed claim.
        try:
            db.close()
        except BaseException as cleanup_error:
            raise cleanup_error from error
        raise


def initialize(db_path, instance_id, initial_actors, *, authority_path):
    """Create a new isolated authority. Existing paths are never overwritten."""
    path, authority_path, actors = initialization.preflight(db_path, instance_id, initial_actors, authority_path)
    try:
        attempt = initialization.begin(authority_path, path, instance_id)
    except FileExistsError as error:
        raise AuthorityError("INITIALIZATION_PATH_OCCUPIED", "Another initialization claimed these paths; this attempt will not adopt or replace them") from error
    except Exception as error:
        raise initialization.incomplete() from error
    publication_attempted = False
    try:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd = os.open(str(path), os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
        os.close(fd)
        binding, anchor = prepare_authority(authority_path, path, instance_id)
        db, _ = _connect(path, write=True, initializing=True)
        try:
            db.execute("BEGIN IMMEDIATE")
            for statement in SCHEMA + DRAFT_SCHEMA + DELIVERY_SCHEMA + CONVERSATION_SCHEMA + RUNNER_SCHEMA + MEMORY_SCHEMA + MEDIA_SCHEMA + OPENING_SCHEMA + HOSTED_SCHEMA + TOPIC_STATE_SCHEMA + MESSAGE_TIME_SCHEMA + WAITING_ORDER_SCHEMA + MARK_SCHEMA + MESSAGE_INTENT_SCHEMA + ASK_WAIT_SCHEMA + WORK_SCHEMA + WRITTEN_SCHEMA + COLOR_SCHEMA + DELIVERY_TOPIC_FRESH + ACTIVITY_SCHEMA + MEMORY_READ_SCHEMA + RESPONSIBILITY_SCHEMA + SOURCE_SCHEMA + WAKE_HEALTH_SCHEMA + RELEASE_SCHEMA + OTHERS_SCHEMA + TURN_ACTIVITY_BACKFILL + WHISPER_SCHEMA + STANDING_SCHEMA + PIPELINE_SCHEMA + CHECKS_SCHEMA + PROBLEMS_SCHEMA + KINDS_SCHEMA + list(PIPELINE_DECIDED_AGAIN_UP) + PIPELINE_FACTS_SCHEMA + HEALTH_SCHEMA + REACTION_SCHEMA + ORDER_SCHEMA + BLOCKS_SCHEMA + MEMORY_DRAFT_SCHEMA + MESSAGE_EDIT_UP + EDIT_SESSION_UP + JUDGMENT_SCHEMA + INVITATIONS_SCHEMA + TOOLS_SCHEMA + ENDS_SCHEMA + TOPIC_POSITION_SCHEMA + WRITER_SCHEMA + COVER_WAIT_SCHEMA + MEMORY_ACTION_SCHEMA + MOVE_SCHEMA + ASK_COVER_SCHEMA + DOSSIER_ORDER_SCHEMA + WITHDRAWAL_SCHEMA + REQUEST_UP + QUESTION_SCHEMA + ANSWER_UP + REMOVAL_UP + OUTCOME_COLOR_SCHEMA + FREEZE_SCHEMA + SOURCE_COVER_SCHEMA + DIM_SCHEMA + SEAT_SCHEMA + END_SCHEMA + LINK_SCHEMA + ACT_TRASH + EXCHANGE_UP + TEMPLATE_SCHEMA + MEMORY_TRANSFER_SCHEMA + SETTINGS_SCHEMA + EDIT_ECHO_UP + SCHEDULE_UP:
                db.execute(statement)
            for statement in (SEARCH_FRESH + TAG_SCHEMA + media_removal.REMOVAL_SCHEMA + TOOL_USAGE_UP +
                              OPERATION_TIME_UP + RESOURCE_TAG_SCHEMA + OPERATION_ACTOR_TIME_UP +
                              PROMPT_SCHEMA + RETIREMENT_UP + ROLE_SCHEMA + DELEGATION_UP + PASSKEY_RECORDS_UP +
                              DELEGATION_OPERATOR_UP + TAG_COUNTS_UP + FILE_TAG_UP + PAGE_TAG_UP + LINK_TAG_UP + OPERATE_UP +
                              WATCHER_UP + list(POST_ANSWER_UP) + IMAGE_EDIT_UP + MESSAGE_LINK_SCHEMA + list(EMOJI_UP) + list(DESIGN_UP) +
                              DIRECTED_DELIVERY_FRESH + FOLDER_SCHEMA + KNOWLEDGE_UP + KNOWLEDGE_HISTORY_UP +
                              WIKI_UP + WIKI_LATER_UP + WIKI_PLACEMENT_INDEX_UP + PULSE_UP + OUTCOME_PULSE_UP + PEOPLE_SCHEMA):
                db.execute(statement)
            db.execute("INSERT INTO metadata VALUES ('instance_id',?)", (instance_id,))
            db.execute("INSERT INTO metadata VALUES ('schema_version',?)", (SCHEMA_VERSION,))
            db.execute("INSERT INTO metadata VALUES ('commit_seq','0')")
            db.execute("INSERT INTO metadata VALUES ('commit_id',?)", (uuid.uuid4().hex,))
            # A new instance has nothing red: no runner has run, no work waits, no wake was tried (health.py).
            db.execute("INSERT INTO metadata VALUES (?,?)", (LIGHT_KEY, json.dumps({"red": [], "seq": 0}, separators=(",", ":"))))
            db.executemany("INSERT INTO metadata VALUES (?,?)", list(binding.items()))
            db.executemany("INSERT INTO actors(id,kind,name) VALUES (?,?,?)", actors)
            db.commit()
        finally:
            # close rolls an uncommitted transaction back. Cleanup failures
            # also go through the typed initialization outcome below.
            db.close()
        publication_attempted = True
        publish_initial(binding, anchor)
        initialization.complete(authority_path, attempt)
    except Exception as error:
        # Publication may have succeeded before a subsequent fsync failed.
        # Never call that definitely uninitialized or remove its artifacts.
        if publication_attempted:
            raise AuthorityError("INITIALIZATION_UNCONFIRMED", "Authority publication was attempted but completion was not confirmed. Preserve the selected paths and inspect their state") from error
        raise initialization.incomplete() from error
    return {"instance_id": instance_id, "db_path": str(path), "binding": binding}


class StoreOpenError(StoreError):
    """A pre-dispatch opening failed, without dispatching any command."""

    def __init__(self, code, message, retryable=False):
        self.code, self.retryable = code, retryable
        super().__init__(message)


# A topic list's row: the topic with its message count and the sequence of its newest message, read through its one-row
# summary (a topic names no message here, so no whisper is read; tests/test_whispers.py).
_TOPIC_SUMMARY = "LEFT JOIN topic_summaries s ON s.topic_id=t.id LEFT JOIN messages m ON m.id=s.latest_message_id "


from .current_rule import CurrentRule
from .hosted_recovery import HostedRecovery
from .team_calendar import TeamCalendar
from .team import Team
from .people import PEOPLE_SCHEMA, PEOPLE_WORKSPACE, People, reader_title


class Store(PasskeySetup, PasskeySessions, PasskeyEnd, People, PeopleAdmin, OutsideAgents, DelegatedActs, Search, ScheduleDefinitions, ReleaseCards, ActionPerformance, CurrentRule, PieceClock, HostedRecovery, WorkspaceLinks, InternalLinks, MentionReach, RailDimming, Unfollow, Onboarding, Assessments, HostedControl, Drafts, Openings, Delivery, Conversation, Runner, Memory, Media, RoutePins, Changes, TopicState, Marks, Colors, OutcomeColors, Responsibility, Sources, WakeHealth, Health, Releases, Checks, OutcomeKind, OutcomeEnd,
            OutcomeLight, StandingConversation, Pipeline, Reactions, OutlineOrder, Stacks, TopicPins, ImageStars, TopicPulse, OutcomePulse, Covers, CoverTrial, DossierWakes, CoverRefresh, DossierMove, DossierTags, FileTags, PageTags, DossierBatch, DossierSelection, AskCover, Blocking, MessageEdit, Invites, Tools, Withdrawal, RefreshDelivery, Questions, AnswerDelivery, Removal, HostedSeats, Team, TeamCalendar, AgentRoles, AgentPrompts, HostedPrompts, Retirements, TopicFolders, Knowledge, WikiPages, WikiRecords, WikiDossiers, WikiProposals, WikiSuggestions, WikiViews, WikiPictures, DataSubjectMessages, ResearchWikis, WikiFrameViews, WikiBuild):
    def __init__(self, db_path, expected_instance_id, *, expected_binding, machine=None, tools=None):
        self.path = Path(db_path).resolve()
        # The skills' and tools' records, read once from this code's own checkout (or the directory a test passes in):
        # the code a process runs does not change under it (tool_records.Records, docs/skills-and-tools.md).
        self.tool_records = ToolRecords(Path(__file__).resolve().parents[1] if tools is None else tools)
        self._bind(expected_instance_id, expected_binding, machine)
        self._open()

    def _bind(self, expected_instance_id, expected_binding, machine):
        # What reads the Mac's load for the Health view (health.machine_load when None).
        self._machine = machine
        self.instance_id = _identifier(expected_instance_id, "instance_id")
        self._authority = Authority(self.path, self.instance_id, expected_binding)
        self._person_access = None
        self._people_operator = None
        self._outside_access = None

    @classmethod
    def read_capabilities(cls, profile, actor, *, session=None):
        """Read the page's capabilities in the profile opening transaction.

        No Store or data survives this request. This view needs no tool files.
        Keep opening failures distinct from refusals within the view.
        """
        store = cls.__new__(cls)
        store.path = Path(profile.db_path).resolve()
        store._bind(profile.instance_id, profile.binding, None)
        return store._open(capabilities=(actor, session))

    def _open(self, *, capabilities=None):
        opening_error = None
        try:
            with self._authority.shared() as fence:
                try:
                    if capabilities is None:
                        db, runtime = _read_connect(self.path, fence=fence)
                    else:
                        db, runtime = request_trace.connect(_read_connect, "view/capabilities", self.path, fence=fence)
                    clean = False
                    try:
                        db.execute("BEGIN")
                        fence.verify()
                        self._check_instance(db)
                        if capabilities is not None:
                            actor, session = capabilities
                            reader = self if session is None else self._scope_person_session(*session)
                            answer = reader._view(actor, "capabilities", {}, opening=(db, runtime, fence))
                            clean = "error" not in answer
                            return answer
                        clean = True
                    finally:
                        try:
                            read_connections.finish(db, clean, opening=True)
                        except (sqlite3.Error, OSError) as error:
                            raise StoreOpenError("STORE_OPEN_UNCONFIRMED", "Opening connection cleanup could not be confirmed") from error
                except (sqlite3.Error, OSError) as error:
                    # Decide retryability only after the fence also closes.
                    opening_error = error
        except (sqlite3.Error, OSError) as error:
            raise StoreOpenError("STORE_OPEN_UNCONFIRMED", "Opening authority cleanup could not be confirmed") from error
        except Refusal as exc:
            raise StoreOpenError(exc.code, exc.message) from exc
        if opening_error is not None:
            # _connect chains failed setup cleanup from the original error.
            if runner_faults.busy(opening_error):
                raise StoreOpenError("DATABASE_BUSY", "The selected instance is busy", retryable=True) from opening_error
            raise StoreOpenError("STORE_OPEN_UNCONFIRMED", "The selected instance could not be opened") from opening_error

    @property
    def binding(self):
        return dict(self._authority.binding)

    def runner_guard(self, runner_id):
        return self._authority.runner_guard(runner_id)

    def wait_for_runner_guard(self):
        self._authority.wait_for_runner_guard()

    def register_actor(self, actor_id, kind, name):
        """Register one enabled actor from the local operator program."""
        _identifier(actor_id, "actor_id")
        if kind not in ("human", "agent"):
            raise Refusal("INVALID_ARGUMENT", "An actor is a human or an agent")
        if not _body(name).strip():
            raise Refusal("INVALID_ARGUMENT", "An actor needs a name")

        def write(db):
            self._register_actor(db, actor_id, kind, name)
            return True
        self._operator_write(write, "registered", "registration")
        return {"instance_id": self.instance_id, "actor": {"id": actor_id, "kind": kind, "name": name, "enabled": True}}

    def _register_actor(self, db, actor_id, kind, name):
        if db.execute("SELECT 1 FROM actors WHERE id=?", (actor_id,)).fetchone():
            raise Refusal("ACTOR_EXISTS", "This actor ID is already registered")
        db.execute("INSERT INTO actors(id,kind,name) VALUES (?,?,?)", (actor_id, kind, name))
        if kind == "human":
            set_steady_order(db, actor_id, True, 1)
        self._actor_directory_change(db)
        return {"id": actor_id, "kind": kind, "name": name, "enabled": True}

    def _actor_directory_change(self, db):
        self._change(db, "directory", self.instance_id, "actors", self.instance_id, self._commit_seq(db) + 1)

    def record_release(self, record):
        """Operator record of one release (docs/releases.md); never a command or an HTTP route."""
        found = {}

        def write(db):
            found["release"], written = write_release(db, record, _now_ms())
            if written:
                from .for_you_releases import queue_notices
                queue_notices(db, found["release"])
                backfill_fence = self._met_wait_backfill_fence(db)
                self._ship_release(db, found["release"])
                if backfill_fence is not None:
                    self._initialize_met_wait_counts(db, backfill_fence)
                self._clock_record_release(db, found["release"])
            return written
        written = self._operator_write(write, "recorded", "release record")
        return {"instance_id": self.instance_id, "release": found["release"], "recorded": written}

    def attach_judgment(self, number, judgment):
        """Operator attachment of a release's hosted judgment (docs/releases.md); never a command or an HTTP route."""
        found = {}

        def write(db):
            found["release"], written = write_judgment(db, number, judgment, _now_ms())
            return written
        attached = self._operator_write(write, "attached", "release judgment")
        return {"instance_id": self.instance_id, "release": found["release"], "attached": attached}

    def record_release_disk(self, record):
        found = {}

        def write(db):
            found["disk-freed"], written = write_disk_freed(db, record, _now_ms())
            if written:
                self._change(db, "workspace", record["workspace_id"], "checks", "disk-freed", self._commit_seq(db) + 1)
            return written

        recorded = self._operator_write(write, "recorded", "disk reading")
        return {"instance_id": self.instance_id, "disk-freed": found["disk-freed"], "recorded": recorded}

    def import_pipeline(self, seed, actor):
        """Operator import of the hand-written pipeline (docs/pipeline.md); never a command or an HTTP route."""
        found = {}

        def write(db):
            found["report"] = import_seed(self, db, seed, actor, _now_ms())
            return found["report"]["imported"]
        self._operator_write(write, "imported", "pipeline import")
        return dict(found["report"], instance_id=self.instance_id)

    def record_checks(self, run, actor):
        """Operator record of one release-check run and its base rerun (docs/targets.md); never a command or an HTTP route."""
        found = {}

        def write(db):
            found["report"] = record_checks(self, db, run, actor)
            return found["report"]["recorded"]
        self._operator_write(write, "recorded", "check run")
        return dict(found["report"], instance_id=self.instance_id)

    def import_checks(self, seed, actor):
        """Operator import of an outcome's target, checks and problems found (docs/targets.md); never a command or an HTTP route."""
        found = {}

        def write(db):
            found["report"] = import_checks(self, db, seed, actor, _now_ms())
            return found["report"]["checks_imported"]
        self._operator_write(write, "imported", "checks import")
        return dict(found["report"], instance_id=self.instance_id)

    def _operator_write(self, write, done, noun, *, allow_person_session=False):
        """Run write(db) in one short write transaction; it returns whether it changed anything."""
        if self._person_access is not None and not allow_person_session:
            raise Refusal("FORBIDDEN", "This action requires the local operator")
        with self._authority.shared() as fence:
            db = None
            try:
                db, _ = _connect(self.path, write=True, fence=fence)
                db.execute("BEGIN IMMEDIATE")
                fence.verify()
                self._check_instance(db)
                changed = write(db)
                if changed:
                    # Every commit keeps what is red with it (health.py).
                    self._health_commit(db, _delivery._now_ms())
                journal.commit(db, self.path)
                return changed
            except sqlite3.Error as error:
                if runner_faults.busy(error):
                    raise StoreOpenError("DATABASE_BUSY", "The selected instance is busy; nothing was " + done, retryable=True) from error
                raise StoreError("The %s could not be confirmed" % noun) from error
            finally:
                if db is not None:
                    if db.in_transaction:
                        db.rollback()
                    db.close()

    def _passkey_read(self, read, *, noun="passkey records"):
        with self._authority.shared() as fence:
            try:
                db, _ = _read_connect(self.path, fence=fence)
                clean = False
                try:
                    # A later view may promote its transaction. Only this
                    # checkout is read-only, even for a warm connection.
                    db.execute("PRAGMA query_only=ON")
                    db.execute("BEGIN")
                    fence.verify()
                    self._check_instance(db)
                    result = read(db)
                    db.execute("PRAGMA query_only=OFF")
                    clean = True
                    return result
                finally:
                    # Reset closes outstanding cursors and rolls back before
                    # reuse. Discard the handle on any failure, even a refusal.
                    read_connections.finish(db, clean)
            except sqlite3.OperationalError as error:
                if "locked" in str(error).lower() or "busy" in str(error).lower():
                    raise StoreOpenError("DATABASE_BUSY", "The selected instance is busy", retryable=True) from error
                raise StoreError("The %s could not be read" % noun) from error

    def for_person_session(self, token):
        """Return a request-scoped Store and its authenticated session facts."""
        if self._person_access is not None:
            raise session_refusal()
        session = self.read_person_session(token)
        return self._scope_person_session(token, session["person_id"]), session

    def _scope_person_session(self, token, person_id):
        """Carry authenticated request facts to transactions that verify them again."""
        if self._person_access is not None:
            raise session_refusal()
        scoped = copy(self)
        scoped._person_access = (token, person_id)
        return scoped

    def _scope_people_operator(self, operator_id, origin):
        """Carry trusted listener configuration into the People transaction."""
        scoped = copy(self)
        scoped._people_operator = (operator_id, origin)
        return scoped

    @property
    def person_actor(self):
        return self._person_access[1] if self._person_access is not None else None

    def _require_session_actor(self, actor):
        if self._person_access is not None and self.person_actor != actor:
            raise session_refusal()

    def _check_instance(self, db):
        row = db.execute("SELECT value FROM metadata WHERE key='instance_id'").fetchone()
        if row is None or row[0] != self.instance_id:
            raise Refusal("INSTANCE_MISMATCH", "The selected instance does not match")
        metadata = dict(db.execute("SELECT key,value FROM metadata WHERE key IN ('schema_version','commit_seq','commit_id','authority_id','authority_path','authority_epoch')"))
        stored = metadata.get("schema_version")
        from .migrations import newer, unfinished, upgradable
        # The version comes first, as in recovery and migrate: a later layout
        # may keep its commit identity differently, so a database this code is
        # too old for is told so, whatever that identity looks like.
        if newer(stored):
            raise Refusal("SCHEMA_MISMATCH", "This database is at schema version %s, which this code (version %s) cannot "
                          "read or migrate; run code that reads version %s. Nothing was changed" % (stored, SCHEMA_VERSION, stored))
        # Damaged commit identity is damage at any other version: no migrate
        # advice, since migrate would carry the damage forward.
        if not commit_identity_intact(metadata):
            raise Refusal("SCHEMA_MISMATCH", "This database schema is unsupported; no automatic migration was attempted")
        if stored != SCHEMA_VERSION:
            # Migrate is the remedy only when this code can move the database
            # up to its own version; anything else is damage.
            if upgradable(stored):
                raise Refusal("SCHEMA_MISMATCH", "This database is at schema version %s and this code reads version %s; "
                              "move it with bin/aim-next-admin migrate. Nothing was changed" % (stored, SCHEMA_VERSION))
            raise Refusal("SCHEMA_MISMATCH", "This database schema is unsupported; no automatic migration was attempted")
        if unfinished(db, stored):
            raise Refusal("SCHEMA_MISMATCH", "This database was stamped schema version %s by an earlier form of that upgrade; "
                          "finish it with bin/aim-next-admin migrate. Nothing was changed" % stored)
        if any(metadata.get(key) != value for key, value in self.binding.items()):
            raise AuthorityError("AUTHORITY_CHANGED", "Binding changed: activate a recovery copy at a new path")
        self._check_person(db)

    def _check_person(self, db):
        if self._person_access is not None:
            token, person = self._person_access
            session = require_person_session(db, self.binding, token, _now_ms())
            if session["person_id"] != person:
                raise session_refusal()

    @staticmethod
    def _advance_commit_seq(db):
        # The sequence stops one short of SQLite's largest integer, past which
        # CAST+1 would store a float: every value it writes is one the store
        # accepts again (commit_identity_intact).
        changed = db.execute("UPDATE metadata SET value=CAST(value AS INTEGER)+1 "
                             "WHERE key='commit_seq' AND CAST(value AS INTEGER) < 9223372036854775806").rowcount
        identified = db.execute("UPDATE metadata SET value=? WHERE key='commit_id'", (uuid.uuid4().hex,)).rowcount
        if changed != 1 or identified != 1:
            raise StoreError("The durable commit identity is unavailable")

    def _actor(self, db, actor):
        _identifier(actor, "actor")
        row = db.execute("SELECT * FROM actors WHERE id=? AND enabled=1", (actor,)).fetchone()
        if row is None:
            raise Refusal("INVALID_ACTOR", "No active actor binding for this instance")
        return row

    def _receipt(self, envelope, status, recorded, result=None, affected=None, error=None):
        answer = {"instance_id": self.instance_id, "operation_id": envelope.get("operation_id"),
                  "kind": envelope.get("kind"), "status": status, "recorded": recorded,
                  "result": result, "affected": affected or []}
        if error is not None:
            answer["error"] = error
        return answer

    def _refusal(self, envelope, exc, recorded=False):
        error = {"code": exc.code, "message": exc.message, "retryable": False}
        if exc.details is not None:
            error["details"] = exc.details
        if exc.current_versions is not None:
            error["current_versions"] = exc.current_versions
        return self._receipt(envelope, "rejected", recorded, error=error)

    def command(self, actor, envelope, *, defer_wiki_notice=False, place_sent=False, draft_echo=False):
        if isinstance(envelope, dict) and envelope.get("kind") in ("outside_agent.invite", "outside_agent.reissue"):
            return self._outside_agent_onboard(actor, envelope)
        if isinstance(envelope, dict) and envelope.get("kind") in ("people.register", "people.setup_link"):
            return self._people_link_command(actor, envelope)
        if isinstance(envelope, dict) and envelope.get('kind') == 'agent_prompt.save':
            args = envelope.get('args')
            if isinstance(args, dict) and set(args) == {'seat_file'} and args['seat_file'] is True:
                return self._import_seat_prompt(actor, envelope)
        if isinstance(envelope, dict) and envelope.get("kind") == "pipeline.day_cover_refresh":
            args = envelope.get("args")
            if isinstance(args, dict) and args.get("chart") is True:
                return self._refresh_day_cover_with_chart(actor, envelope)
        receipt = self._execute_command(actor, envelope, place_sent=place_sent, draft_echo=draft_echo)
        if not defer_wiki_notice:
            result = receipt.get("result") or {}
            if result.get("wiki_offer") is not None:
                self._publish_wiki_done_offer(result["wiki_offer"])
            if receipt.get("kind") == "stack.batch":
                for offer in result.get("wiki_offers", {}).values():
                    self._publish_wiki_done_offer(offer)
        return receipt

    @staticmethod
    def _for_you_unchanged(db, envelope, actor_kind, affected, since):
        # Keep the broader content stamp for the inbox, unread counts and
        # badges. Only positively classified writes can reuse For you.
        kind, args = envelope["kind"], envelope["args"]
        if kind in ("draft.save", "submission.prepare", "opening.save", "opening.discard",
                    "message.mark", "message.star", "image.star", "memory.star", "memory.read"):
            return True
        if kind == "delivery.ack" and actor_kind == "agent":
            # Releasing held deliveries or settling a linked reply wait
            # can affect another reader. Only skip a routine acknowledgment.
            return (all(item["kind"] == "delivery" for item in affected)
                    and db.execute("SELECT 1 FROM changes WHERE seq>? AND NOT "
                                   "(resource_kind='delivery' AND resource_id=? AND version=2) LIMIT 1",
                                   (since, envelope["target"]["delivery_id"])).fetchone() is None)
        if (kind == "message.post" and args.get("intent") == "tell"
                and not args.get("reply_to") and not args.get("whisper")
                and not (set(args) - {"body", "intent", "addressees", "reply_to", "divergence_reason"})):
            # A new Tell can be unread but cannot be an Answer. Its optional
            # first cover only explains the new subject and has no waits.
            # Any other change in this transaction requires a fresh read.
            message = next((item["id"] for item in affected if item["kind"] == "message"), None)
            return db.execute(
                "SELECT 1 FROM changes c WHERE c.seq>? AND c.resource_kind NOT IN ('topic','delivery') "
                "AND NOT (c.resource_kind='acts' AND EXISTS (SELECT 1 FROM message_acts a "
                "WHERE a.id=c.version AND a.kind='cover' AND a.message_id=? AND a.revision=1)) LIMIT 1",
                (since, message)).fetchone() is None
        return False

    def _execute_command(self, actor, envelope, preflight=None, effect=None, *, place_sent=False, draft_echo=False):
        # Media streaming uses a short preflight and this same receipt path
        # for its final metadata write. Neither adapter owns another journal.
        if not isinstance(envelope, dict):
            envelope = {}
        db = None
        fence = None
        hold = WriteHold()
        try:
            if envelope.get("instance_id") != self.instance_id:
                raise Refusal("INSTANCE_MISMATCH", "Command belongs to another instance")
            envelope = _command_envelope(envelope)
            op_id, kind = envelope["operation_id"], envelope["kind"]
            fingerprint = operation_fingerprint(envelope)
            fence = self._authority.shared()
            fence.__enter__()
            operation = 'command/' + kind if kind in COMMANDS else 'command/unknown'
            db, _ = request_trace.connect(_connect, operation, self.path, write=True, fence=fence)
            # All command checks, including the deduplication lookup, share the
            # write transaction. Python's implicit DML BEGIN is insufficient.
            if preflight is None:
                hold.begin(db)
            else:
                db.execute("BEGIN")
            # Revalidate after SQLite has opened and locked its database. The
            # pathname may have been replaced after the fence's first check.
            fence.verify()
            self._check_instance(db)
            self._require_session_actor(actor)
            identity = self._actor(db, actor)
            if envelope["expected"]["authority"] != {"authority_id": fence.record["authority_id"], "authority_epoch": fence.record["epoch"]}:
                raise AuthorityError("AUTHORITY_CHANGED", "This act belongs to another authority epoch; reconcile it without changing its captured binding")
            self._outside_command_scope(db, actor, envelope)
            if kind in PEOPLE_COMMANDS:
                self._require_people_operator(db, actor)
                if "for_actor" in envelope:
                    raise Refusal("FORBIDDEN", "People administration cannot be delegated", recorded=False)
            writer = None
            act = None
            if "for_actor" in envelope:
                if not (delegation.enabled() or delegation.operator_writer(identity)) or preflight is not None or effect is not None:
                    raise Refusal('DELEGATION_DISABLED', 'Delegated commands are unavailable', recorded=False)
                writer, actor = actor, envelope['for_actor']
            delegation.check_identity(db, writer, actor, envelope)
            stored_op = delegation.storage_id(writer, op_id)
            previous = db.execute("SELECT fingerprint,outcome,writer_id FROM operations WHERE actor_id=? AND id=?",
                                  (actor, stored_op)).fetchone()
            if writer is not None and previous is None:
                act = self._delegation_scope(db, writer, actor, envelope)
            if previous is not None:
                if previous["fingerprint"] != fingerprint or previous["writer_id"] != writer:
                    raise Refusal("OPERATION_PAYLOAD_MISMATCH", "This operation already names different content")
                db.rollback()
                hold.released()
                return json.loads(previous["outcome"])
            # Former clients may recover an exact receipt above. New attempts
            # must leave no receipt, reservation, change notification or wake.
            if kind == "stack.tag" or (kind == "stack.batch" and envelope["args"].get("act") == "stack.tag"):
                raise Refusal("UNKNOWN_COMMAND", "Personal tags are no longer available", recorded=False)
            self._check_send_reservation(db, actor, envelope, delegated=act)
            if writer is None:
                self._check_media_reservation(db, actor, envelope)
            if preflight is not None:
                value = preflight(db, actor, envelope)
                db.rollback()
                return value
            echo = {}
            db.execute("SAVEPOINT effect")
            try:
                handler = getattr(self, COMMANDS[kind]) if kind in COMMANDS else None
                if handler is None:
                    raise Refusal("UNKNOWN_COMMAND", "Unsupported command kind")
                since = db.execute("SELECT coalesce(max(seq),0) FROM changes").fetchone()[0]
                token = delegation.current_act.set(act)
                # Reuse the authenticated writer for Wiki policy checks.
                recording_actor = wiki_recording_actor.set((db, actor, identity["kind"]))
                try:
                    if draft_echo and kind == "draft.save" and writer is None and effect is None and identity["kind"] == "human":
                        result, affected = handler(db, actor, envelope, echo=echo)
                    else:
                        result, affected = (effect if effect is not None else handler)(db, actor, envelope)
                finally:
                    wiki_recording_actor.reset(recording_actor)
                    delegation.current_act.reset(token)
                # A reached, archived or completed outcome is kept to read: nothing a command writes may land in it (D42, 4.5, item 404).
                self._refuse_closed(db, actor, kind, since)
                receipt = self._receipt(envelope, "committed", True, result, affected)
            except CheckStopped as exc:
                db.execute("ROLLBACK TO effect")
                db.execute("RELEASE effect")
                # Only trial bookkeeping survives. The reply remains unrecorded
                # and keeps the writer's saved operation available to reconcile.
                cover_check_stopped(db, exc, stored_op)
                journal.commit(db, self.path)
                hold.released()
                return self._refusal(envelope, exc)
            except Refusal as exc:
                db.execute("ROLLBACK TO effect")
                if not exc.recorded:
                    raise
                receipt = self._refusal(envelope, exc, recorded=True)
            db.execute("RELEASE effect")
            # Count each refused publication once, alongside its saved receipt.
            now = _delivery._now_ms()
            refusal_code = (receipt.get("error") or {}).get("code")
            if refusal_code in ask_guidance.COUNTED_REFUSALS:
                agent_prose.record_count(db, ask_guidance.REFUSAL_PREFIX + refusal_code + ":" + (writer or actor), now)
            # The failed claim has rolled back. Record its signal with the receipt, once per operation.
            if (refusal_code == "LANE_BUSY" and kind == "pipeline.piece_start"
                    and writer is None and identity["kind"] == "agent"):
                record_busy_lane(db, actor, envelope, now)
            # Any recorded act is a sign of life: the actor's wakes are answered.
            self._sign_of_life(db, writer or actor, now)
            self._health_acted(db, writer or actor, now)
            record_operation(db, actor, stored_op, fingerprint, kind, receipt, now, writer=writer)
            if act is not None:
                delegation.record(db, act, op_id)
            # What is red may have changed with this act (health.py); the last step before the commit.
            reading = None
            if (kind == "topic.read_through" and receipt["status"] == "committed"
                    and writer is None and identity["kind"] == "human"):
                # Reading a scheduled result can hide a notice even if the
                # reader received no delivery. Advance only their read stamp.
                reading = actor, result["acknowledged"] or bool(affected)
            # A private observation adds no browser content and must not wake the page's refresh readers.
            # If the same transaction publishes a health notice, _health_commit still advances content.
            observation = (kind == "performance.record" and receipt["status"] == "committed"
                           and writer is None and identity["kind"] == "human")
            # Existing completion batches only advance Health when something changed.
            completion_sample = observation and any(row["kind"] in COMPLETION_SAMPLE_KINDS
                                                     for row in envelope["args"]["records"])
            # Team follows even commits that leave the feed's content version alone.
            for_you_unchanged = (receipt["status"] == "committed" and writer is None and effect is None
                                 and self._for_you_unchanged(db, envelope, identity["kind"], affected, since))
            self._health_commit(db, now, always=not completion_sample, for_you_unchanged=for_you_unchanged,
                                content_unchanged=observation, read_through=reading)
            # A settlement or another consequence of the same transaction
            # must wake every reader, including the writer. Bound this check
            # to the two expected keys and one possible extra key.
            if echo and receipt["status"] == "committed":
                changes = db.execute("SELECT scope_kind,scope_id,resource_kind,resource_id FROM changes "
                                     "WHERE seq>? ORDER BY seq LIMIT 3", (since,))
                if [tuple(row) for row in changes] == [
                        ("actor", actor, "draft", result["draft_id"]),
                        ("actor", actor, "yours", envelope["args"]["source_ref"]["id"])]:
                    receipt = dict(receipt, **echo)
            journal.commit(db, self.path)
            hold.released()
        except Refusal as exc:
            return self._refusal(envelope, exc)
        except AuthorityError as exc:
            return self._receipt(envelope, "retryable" if exc.retryable else "rejected", False,
                                 error={"code": exc.code, "message": exc.message, "retryable": exc.retryable})
        except sqlite3.IntegrityError:
            return self._receipt(envelope, "rejected", False, error={
                "code": "INTERNAL_ERROR", "message": "No outcome was recorded; reconcile before continuing", "retryable": False})
        except sqlite3.OperationalError as exc:
            if "locked" in str(exc).lower() or "busy" in str(exc).lower():
                return self._receipt(envelope, "retryable", False, error={
                    "code": "DATABASE_BUSY", "message": "This attempt is busy; reconcile the original operation before retrying", "retryable": True})
            raise StoreError("Storage operation could not be completed") from exc
        finally:
            if db is not None:
                if db.in_transaction:
                    db.rollback()
                    hold.released()
                db.close()
            if fence is not None:
                fence.close()
            hold.publish(self.path, 'command')

        # Only a fresh commit reaches here. Replays return the saved receipt
        # above, and both the writer connection and its authority fence are closed.
        if place_sent and kind == "message.send" and writer is None and receipt["status"] == "committed":
            try:
                result = receipt["result"]
                page = self._view(actor, "topic_messages", {
                    "topic_id": result["topic"]["id"], "audience": "all", "direction": "before",
                    "cursor": result["seq"] + 1, "limit": 1,
                }, sent_placement=True)
                if "error" not in page and len(page["items"]) == 1:
                    item = page["items"][0]
                    if item["id"] == result["message_id"] and item["seq"] == result["seq"]:
                        return dict(receipt, placed=page)
            except Exception:
                # An unavailable projection must never cast doubt on delivery.
                pass
        return receipt

    def view(self, actor, view_name, args, *, probe_passkey_helper=True):
        answer = self._view(actor, view_name, args)
        if view_name == "health" and probe_passkey_helper and "error" not in answer:
            from . import passkey_helper
            # This host probe needs neither the database snapshot nor the authority fence.
            answer["passkey_helper"] = passkey_helper.health(self.path)
        return answer

    def _view(self, actor, view_name, args, between=None, marks=True, *, opening=None, sent_placement=False):
        """One view, read in one transaction. between and marks are test seams (docs/message-edit.md): between() runs
        after phase 1's rollback and before phase 2, and marks=False runs the handler with nothing marked or recorded."""
        failed = False
        db = None
        fence = None
        data_version = None
        try:
            args = _view_arguments(view_name, args)
            if opening is None:
                fence = self._authority.shared()
                fence.__enter__()
                connect = partial(_read_connect, busy_ms=0) if sent_placement else _read_connect
                db, runtime = request_trace.connect(connect, 'view/' + view_name, self.path, fence=fence)
                db.execute("BEGIN")
                fence.verify()
                # Opt in only message pages backed by this snapshot. Other views
                # can depend on host state. Take the stamp before any other SQL.
                if marks and not sent_placement and view_name in ("topic_messages", "source", "knowledge_subject_messages"):
                    data_version = _data_version(db)
                self._check_instance(db)
            else:
                # Only startup can borrow the transaction checked and owned by _open.
                if view_name != "capabilities":
                    raise StoreError("Only capabilities can run during opening")
                db, runtime, fence = opening
                self._check_person(db)
            self._require_session_actor(actor)
            identity = self._actor(db, actor)
            kind = identity["kind"]
            self._outside_view_scope(db, actor, view_name, args)
            if view_name == "capabilities":
                from .dossier_positions import FORMAT
                outline_version = db.execute("SELECT value FROM metadata WHERE key=?", ('outcome_list:' + actor,)).fetchone()
                return {"read_formats": {"dossier_positions": [FORMAT], "topic_feed_positions": [FORMAT],
                                         "release_cards": ["release-card-v1"],
                                         "image_stars": ["image-stars-v1"], "outline_star_pages": ["outline-star-pages-v1"],
                                         "dossier_reading": ["dossier-reading-v1"]},
                        "instance_id": self.instance_id, "limits": dict(LIMITS), "runtime": runtime,
                        "authority": self._authority.facts(fence.record), "runner": self._runner_facts(db),
                        "outline_version": outline_version[0] if outline_version else '0',
                        "attention": {"after": self._addressed_after(db, actor)}, "actor_kind": kind,
                        "actor_name": identity["name"],
                        **({"dossier_rail_view": dossier_rail_view(db, actor),
                            STEADY_ORDER: steady_order(db, actor), "prose": agent_prose.preference(db, actor),
                            "dossier_settings": dossier_defaults.settings(db, actor)}
                           if kind == "human" else {}),
                        **({"delegated_acts": True} if delegation.enabled()
                                                         or delegation.operator_writer(identity) else {}),
                        **({"operator_delegation": True} if delegation.operator_writer(identity) else {})}
            if view_name == "operation":
                op_id = _identifier(args.get("operation_id"), "operation_id")
                expected = args.get('expected_fingerprint')
                if 'expected_fingerprint' in args and (type(expected) is not str or len(expected) != 64
                                                       or any(char not in '0123456789abcdef' for char in expected)):
                    raise Refusal('INVALID_ARGUMENT', 'Use an exact saved-request fingerprint')
                if 'for_actor' in args or 'for_workspace' in args:
                    principal = _identifier(args.get('for_actor'), 'for_actor')
                    workspace = _identifier(args.get('for_workspace'), 'for_workspace')
                    if expected is None:
                        raise Refusal('INVALID_ARGUMENT', 'Use the fingerprint of the writer’s exact saved operation')
                    row = delegation.recover(db, actor, principal, workspace, op_id)
                else:
                    row = db.execute("SELECT outcome,fingerprint FROM operations WHERE actor_id=? AND id=?", (actor, op_id)).fetchone()
                if row is not None and expected is not None and row['fingerprint'] != expected:
                    raise Refusal('OPERATION_PAYLOAD_MISMATCH', 'This operation already names different content')
                return json.loads(row['outcome']) if row else {"instance_id": self.instance_id, "operation_id": op_id,
                                                     "status": "unknown", "recorded": False}
            handler = getattr(self, "_view_" + view_name, None)
            if handler is None:
                raise Refusal("UNKNOWN_VIEW", "Unsupported view")
            if sent_placement:
                handler = partial(handler, sent_placement=True)
            return self._hand_over(db, fence, actor, kind, args, handler, between, marks,
                                   read_only=sent_placement, data_version=data_version)
        except Refusal as exc:
            failed = True
            return {"instance_id": self.instance_id, "error": {"code": exc.code, "message": exc.message, "retryable": False}}
        except AuthorityError as exc:
            failed = True
            return {"instance_id": self.instance_id, "error": {"code": exc.code, "message": exc.message, "retryable": exc.retryable}}
        except sqlite3.OperationalError as exc:
            failed = True
            if runner_faults.busy(exc):
                return {"instance_id": self.instance_id, "error": {"code": "DATABASE_BUSY", "message": "Read is temporarily unavailable", "retryable": True}}
            if exc.__cause__ is not None:
                raise StoreOpenError("STORE_OPEN_UNCONFIRMED", "Storage view cleanup could not be confirmed") from exc
            raise StoreError("Storage view could not be read") from exc
        except BaseException:
            failed = True
            raise
        finally:
            try:
                if db is not None:
                    if opening is None:
                        read_connections.finish(db, not failed)
                    elif db.in_transaction:
                        db.rollback()
            except sqlite3.Error as error:
                raise StoreOpenError("STORE_OPEN_UNCONFIRMED", "Storage view cleanup could not be confirmed") from error
            finally:
                if opening is None and fence is not None:
                    fence.close()

    def _read_once(self, db, actor, kind, args, handler, marks, *, current=None):
        """Run the handler once with the read context set, and walk its answer at the boundary: the answer with this
        run's markers taken out, the (message_id, revision) pairs it handed, and the clock it read at."""
        if current is None:
            current = _reading(db, kind, marks)
        token = message_edit.reading.set(current)
        try:
            answer = handler(db, actor, args)
        finally:
            message_edit.reading.reset(token)
        answer, pairs = message_edit.handed(db, current, answer)
        removal.refuse_unsent_projection(db, removal.content_ids(answer, pairs, args))
        media_removal.project(db, answer)
        if handler == self._view_workspace_opening and len(_json(answer).encode("utf-8")) > LIMITS["summary_utf8_bytes"]:
            raise Refusal("VIEW_TOO_LARGE", "The outcome opening cannot fit in the bounded response")
        opening = handler == self._view_topic_opening
        if opening or handler == self._view_topic_dossiers:
            counts = (answer["feed"] if opening else answer)["counts"]
            # The optional projection uses only space left by the existing
            # cards and editor, including final attachment annotations.
            optional = [(counts, "waiting_roots", counts.pop("waiting_roots"))]
            if opening:
                optional.extend((answer, key, answer.pop(key)) for key in ("marks", "pipeline_row") if key in answer)
            reply = answer.pop("reply_editor", None) if opening else None
            limit = LIMITS["summary_utf8_bytes"]
            size = len(_json(answer).encode("utf-8"))
            if opening and size > limit:
                answer["editor"] = None
                size = len(_json(answer).encode("utf-8"))
                if size > limit:
                    raise Refusal("VIEW_TOO_LARGE", "The topic opening cannot fit in the bounded response")
            for target, key, value in optional:
                # Both objects already have fields. Replace the braces with one comma.
                field_bytes = len(_json({key: value}).encode("utf-8")) - 1
                if size + field_bytes <= limit:
                    target[key] = value
                    size += field_bytes
                else:
                    reply = None
            # Only spare bytes after every existing field, including media annotations.
            if reply is not None and answer["editor"] is not None:
                field_bytes = len(_json({"reply_editor": reply}).encode("utf-8")) - 1
                if size + field_bytes <= limit:
                    answer["reply_editor"] = reply
        # Empty image/attachment projections have no words marker. Their final
        # content identities cross this same boundary, including raw media.
        if current.agent and marks:
            extra = set(removal.content_ids(answer, pairs, args)) - {identity for identity, _ in pairs} - current.held
            if extra:
                pairs.extend((row[0], row[1]) for row in db.execute(
                    "SELECT m.id," + message_edit.revision('m') + " FROM messages m WHERE m.id IN (SELECT value FROM json_each(?))",
                    (json.dumps(sorted(extra)),)))
        return answer, pairs, current.started_ms

    def _hand_over(self, db, fence, actor, kind, args, handler, between, marks, *, read_only=False, data_version=None):
        """The boundary (docs/message-edit.md, "Exposure"): what leaves the store is the handler's answer with every
        marker taken out, and each person's message whose words reached an agent at a revision it was not yet known to
        have been handed is recorded, so a later edit corrects exactly the agents that were handed the old words.

        A read that grows nothing returns as today, with no write. One that grows rolls back, opens BEGIN IMMEDIATE on
        the same connection under the same fence, and rechecks the snapshot and holds at a fresh clock. An intervening
        commit, changed hold or time-dependent answer requires another read. If nothing grows it rolls back."""
        current = _reading(db, kind, marks)
        answer, pairs, now = self._read_once(db, actor, kind, args, handler, marks, current=current)
        first = removal.first_exposures(db, actor, removal.content_ids(answer, pairs, args)) if marks else []
        grows = message_edit.growing(db, actor, pairs) if kind == 'agent' and marks else []
        if not first and not grows:
            return answer
        if read_only:
            # Only a normal read can promote to a writer to record exposure.
            raise Refusal("EXPOSURE_REQUIRED", "Read the page to record exposure")
        db.rollback()
        if between is not None:
            between()
        _write_wait(db)
        hold = WriteHold()
        hold.begin(db)
        fence.verify()
        self._check_instance(db)
        kind = self._actor(db, actor)["kind"]
        if self._outside_access is not None:
            self._outside_request_topic(db, actor)
        # data_version detects other connections' commits only. Keep this
        # connection exclusively through promotion, with no commit of its own.
        if data_version is not None and not current.clock_used and _data_version(db) == data_version:
            now = _delivery._now_ms()
            # A hold can hide a row omitted from the first page, or revive
            # after a backward clock step. Compare every ID, even off-page.
            if kind != "agent" or message_edit.held_ids(db, now) == current.held:
                return self._finish_exposure(db, hold, actor, answer, first, grows, now)

        answer, pairs, now = self._read_once(db, actor, kind, args, handler, marks)
        grows = message_edit.growing(db, actor, pairs) if kind == 'agent' else []
        first = removal.first_exposures(db, actor, removal.content_ids(answer, pairs, args))
        return self._finish_exposure(db, hold, actor, answer, first, grows, now)

    def _finish_exposure(self, db, hold, actor, answer, first, grows, now):
        if not grows and not first:
            db.rollback()
            hold.released()
            hold.publish(self.path, 'read_exposure')
            return answer
        db.executemany("INSERT INTO message_exposures(actor_id,message_id,revision) VALUES (?,?,?) "
                       "ON CONFLICT(actor_id,message_id) DO UPDATE SET revision=max(revision,excluded.revision)",
                       [(actor, message_id, number) for message_id, number in grows])
        db.executemany("INSERT INTO message_first_exposures VALUES (?,?,?)", [(identity, actor, now) for identity in first])
        # Every commit keeps what is red with it (health.py), at the writer's checked time.
        self._health_commit(db, now, content_unchanged=True)
        journal.commit(db, self.path)
        hold.released()
        hold.publish(self.path, 'read_exposure')
        return answer

    def _workspace(self, db, actor, workspace_id, organise=False):
        """The workspace actor may read (its owner and members), or with organise=True
        may organise (contract.organises). Being coordinator grants no reading."""
        _identifier(workspace_id, "workspace_id")
        row = db.execute("SELECT * FROM workspaces WHERE id=?", (workspace_id,)).fetchone()
        if organise:
            allowed = row and organises(row, actor)
        else:
            allowed = row and (row["owner_id"] == actor or db.execute(
                "SELECT 1 FROM workspace_members WHERE workspace_id=? AND actor_id=?", (workspace_id, actor)).fetchone())
        if not allowed:
            raise Refusal("FORBIDDEN", "No permission for this workspace")
        return row

    def _change(self, db, scope_kind, scope_id, kind, record_id, version):
        db.execute("INSERT INTO changes(scope_kind,scope_id,resource_kind,resource_id,version) VALUES (?,?,?,?,?)",
                   (scope_kind, scope_id, kind, record_id, version))
        # An opaque, reader-scoped list hint travels with Live. No history scan,
        # and private outcomes never change an unrelated reader's key.
        readers = []
        if scope_kind == 'workspace' and kind == 'workspace':
            readers = [row[0] for row in db.execute('SELECT actor_id FROM workspace_members WHERE workspace_id=?', (scope_id,))]
        elif scope_kind == 'actor' and kind in ('workspace', 'outcome_order'):
            readers = [scope_id]
        for reader in readers:
            db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                       ('outcome_list:' + reader, uuid.uuid4().hex))

    def _outcome_change(self, db, workspace_id, version):
        """The outcome's own record changed: its team, owner or coordinator. Open outcome
        pages read the key in the workspace scope, and open topic pages in the outcome
        scope, so a page learns who may organise it now. Sub-collections such as
        Links use their own resource kinds there, without changing this record."""
        self._change(db, "workspace", workspace_id, "workspace", workspace_id, version)
        self._change(db, "outcome", workspace_id, "workspace", workspace_id, version)

    def _command_workspace_create(self, db, actor, envelope):
        args = envelope.get("args", {})
        workspace_id = _identifier(args.get("id") or "w-" + uuid.uuid4().hex)
        if workspace_id == PEOPLE_WORKSPACE:
            raise Refusal("INVALID_ARGUMENT", "This outcome ID is reserved for private topics")
        existing = db.execute("SELECT version FROM workspaces WHERE id=?", (workspace_id,)).fetchone()
        expected = envelope.get("expected", {}).get("workspace_revision", 0)
        if existing is not None:
            versions = None
            try:
                self._workspace(db, actor, workspace_id)
                versions = {"workspace_revision": existing["version"]}
            except Refusal:
                pass
            raise Refusal("REVISION_CONFLICT", "The workspace already exists", versions)
        if expected != 0:
            raise Refusal("REVISION_CONFLICT", "Create requires revision zero", {"workspace_revision": 0})
        title = _body(args.get("title", ""))
        if not title.strip():
            raise Refusal("INVALID_ARGUMENT", "A workspace needs a title")
        team = args.get("team", [])
        if not isinstance(team, list):
            raise Refusal("INVALID_ARGUMENT", "Choose a bounded workspace team")
        team = self._recipients(db, [actor] + team)
        for member in team:
            require_admission(db, actor, member)
        if len(team) > LIMITS["workspace_members"]:
            raise Refusal("TOO_MANY_WORKSPACE_MEMBERS", "Workspace team limit includes its owner")
        coordinator = args.get("coordinator")
        if coordinator is not None and coordinator not in team:
            raise Refusal("INVALID_RECIPIENT", "The coordinator must belong to the chosen team")
        db.execute("INSERT INTO workspaces VALUES (?,?,?,?,?,1)",
                   (workspace_id, actor, title, _body(args.get("purpose", "")), coordinator))
        db.executemany("INSERT INTO workspace_members VALUES (?,?)", [(workspace_id, member) for member in team])
        # Every outcome has its conversation from the moment it is made (standing_conversation.py).
        conversation_id = self._start_conversation(db, workspace_id, [], actor)
        # The outcome's start record: its kind, who started it and when (D41, D22). The
        # kind is chosen on the outcome's page; until then it is to keep.
        self._write_start_kind(db, workspace_id, actor, args.get("kind", KIND_BEFORE_R21), _now_ms())
        self._outcome_change(db, workspace_id, 1)
        return {"workspace": {"id": workspace_id, "owner_id": actor, "title": title, "version": 1},
                "conversation_id": conversation_id}, [
            {"kind": "workspace", "id": workspace_id, "version": 1}]

    def _view_workspace_opening(self, db, actor, args):
        """One authorized opening, including both replay positions (docs/topic-list.md)."""
        workspace_id = _identifier(args.get("workspace_id"), "workspace_id")
        # Both baselines see the same changes head in this read transaction.
        # Keep the ordinary scope checks, including membership, before projecting rows.
        actor_changes = self._view_changes(db, actor, {"scope": {"kind": "actor", "id": actor}})
        workspace_changes = self._view_changes(db, actor, {"scope": {"kind": "workspace", "id": workspace_id}})
        header = self._view_workspace(db, actor, args)
        topics = self._view_workspace_topics(db, actor, {"workspace_id": workspace_id, "build": False,
                                                         "scope": "root", "order_scope": "level", "limit": 20})
        return {"instance_id": self.instance_id, "workspace_id": workspace_id, "header": header, "topics": topics,
                "actor_changes": actor_changes, "workspace_changes": workspace_changes}

    def _view_workspace(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get("workspace_id"))
        # Whether the outcome has its conversation (null for one made before version 28 and not
        # yet started), so a page keeps the conversation's row in its place before reading it.
        conversation = self._conversation_of(db, workspace["id"])
        # Whether it is archived or completed, by whom and when (item 404), or null.
        return {"instance_id": self.instance_id, "workspace": dict(workspace, conversation_id=conversation["id"] if conversation else None,
                                                                    end=end_view(self._end(db, workspace["id"])),
                                                                    **self._outcome_color(db, actor, workspace["id"])),
                "color_palette": list(AGENT_COLORS),
                "relevant_versions": {"workspace": workspace["version"]}}

    def _workspace_attention(self, db, actor, row, rail):
        """Counts and short light use one reader snapshot on both outline reads."""
        workspace = row["id"]
        batch, snoozed = rail.batches[workspace], rail.timers.active
        covers = self._cover_wait_counts(db, actor, workspace_id=workspace, snoozed=snoozed, batch=batch)
        stands = self._outcome_stands(db, actor, row, snoozed=snoozed, batch=batch)
        return {"cover_waiting": sum(covers.values()), "light": stands["light"]}

    def _view_workspaces(self, db, actor, args):
        limit = _page_size(args)
        reached, ended = args.get("reached", False), args.get("ended", False)
        if not isinstance(reached, bool):
            raise Refusal("INVALID_ARGUMENT", "reached is true or false")
        if not isinstance(ended, bool):
            raise Refusal("INVALID_ARGUMENT", "ended is true or false")
        if reached and ended:
            raise Refusal("INVALID_ARGUMENT", "List reached or ended outcomes, one at a time")
        # Creation always includes the owner in this indexed membership set.
        # BLOB substr bounds bytes, including titles containing embedded NUL.
        # Reached outcomes are left out, or listed alone with reached: true (D42); archived and completed ones
        # likewise, listed alone with ended: true (item 404). A reached outcome is never archived or completed.
        reached_sql = "EXISTS (SELECT 1 FROM outcome_reached r WHERE r.workspace_id=w.id)"
        which = reached_sql if reached else ENDED if ended else "NOT %s AND NOT %s" % (reached_sql, ENDED)
        rows = db.execute("SELECT w.id,w.owner_id,substr(CAST(w.title AS BLOB),1,1025) AS title_prefix,w.version,w.coordinator_id "
                          "FROM workspace_members AS m JOIN workspaces AS w ON w.id=m.workspace_id "
                          "WHERE m.actor_id=? AND m.workspace_id>? AND " + which + " ORDER BY m.workspace_id LIMIT ?",
                          (actor, args.get("cursor", ""), limit + 1)).fetchall()
        reached_count = db.execute("SELECT count(*) FROM workspace_members m JOIN outcome_reached r ON r.workspace_id=m.workspace_id "
                                   "WHERE m.actor_id=?", (actor,)).fetchone()[0]
        ended_count = db.execute("SELECT count(*) FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id "
                                 "WHERE m.actor_id=? AND " + ENDED, (actor,)).fetchone()[0]

        counts = RailCounts(self, db, actor, workspaces=[row["id"] for row in rows[:limit]])

        def item(row):
            title, truncated = _prefix(row["title_prefix"])
            build = self._build_counts(counts, self._open_build_topics(db, row["id"]))
            # Where the outcome stands for this reader (item 86, docs/outcome-light.md).
            facts = self._kind_facts(db, row)
            # Its conversation, so a press on it can open that (null for one made before version 28 and not yet started).
            conversation = self._conversation_of(db, row["id"])
            return {"id": row["id"], "owner_id": row["owner_id"], "coordinator_id": row["coordinator_id"], "title": title, "conversation_id": conversation["id"] if conversation else None,
                    "title_truncated": truncated, "version": row["version"],
                    **counts.outcome(row["id"], build), "kind": facts["kind"],
                    "reached_ms": facts["reached"]["ms"] if facts["reached"] else None,
                    "end": end_view(self._end(db, row["id"])),
                    **self._workspace_attention(db, actor, row, counts),
                    **self._outcome_color(db, actor, row["id"])}
        # The person's own order of their outcomes, on every page (outline_order.py).
        return _bounded_page({"instance_id": self.instance_id, "reached_count": reached_count, "ended_count": ended_count,
                              "order": self._outline_order(db, actor), "color_palette": list(AGENT_COLORS)}, rows, limit, item, "id")

    def _view_workspace_counts(self, db, actor, args):
        """Count/light refresh for already loaded outline rows; no list traversal."""
        ids = args.get("workspace_ids")
        include_folders = args.get("folder_counts", False)
        if not isinstance(include_folders, bool):
            raise Refusal("INVALID_ARGUMENT", "Folder counts is true or false")
        if not isinstance(ids, list) or not 1 <= len(ids) <= LIMITS["page_max"]:
            raise Refusal("INVALID_ARGUMENT", "Name one bounded page of outcome IDs")
        for ident in ids:
            _identifier(ident, "workspace_id")
        if len(set(ids)) != len(ids):
            raise Refusal("INVALID_ARGUMENT", "Outcome IDs must be distinct")
        # Project only identity/authority fields; even long outcome titles are
        # outside this read. Check every membership before computing any count.
        rows = db.execute("SELECT w.id,w.owner_id,w.coordinator_id,w.version FROM workspaces w "
                          "WHERE w.id IN (%s) AND (w.owner_id=? OR EXISTS ("
                          "SELECT 1 FROM workspace_members m WHERE m.workspace_id=w.id AND m.actor_id=?))"
                          % ",".join("?" * len(ids)), tuple(ids) + (actor, actor)).fetchall()
        if len(rows) != len(ids):
            raise Refusal("FORBIDDEN", "No permission for this workspace")
        rail = RailCounts(self, db, actor, workspaces=ids)
        items = []
        for row in rows:
            workspace = row["id"]
            build = self._build_counts(rail, self._open_build_topics(db, workspace))
            items.append({"id": workspace, **rail.outcome(workspace, build),
                          **self._workspace_attention(db, actor, row, rail),
                          **self._outcome_color(db, actor, workspace)})
        answer = {"instance_id": self.instance_id, "items": items}
        room = LIMITS["summary_utf8_bytes"] - len(_json(answer).encode("utf-8"))
        if room < 0:
            raise Refusal("VIEW_TOO_LARGE", "The named counts cannot fit in one bounded response")
        # The added field shares the response's braces and adds one comma.
        room -= len(',"folder_counts":{}')
        if include_folders and room >= 0:
            folder_counts = {}
            answer["folder_counts"] = folder_counts
            for workspace in ids:
                rollup = self._folder_counts(db, workspace, rail)
                if rollup is None:
                    continue
                # Count this key's UTF-8 bytes and the comma after a previous key.
                encoded_size = len(_json({workspace: rollup}).encode("utf-8")) - 2 + bool(folder_counts)
                if encoded_size > room:
                    # Preserve complete maps for the leading outcomes and all
                    # ordinary counts. A smaller batch can read the rest.
                    break
                folder_counts[workspace] = rollup
                room -= encoded_size
        return answer

    def _command_person_prose_set(self, db, actor, envelope):
        if self._actor_kind(db, actor) != "human" or "for_actor" in envelope:
            raise Refusal("FORBIDDEN", "Only a person can choose their own message length preference")
        args = envelope["args"]
        if envelope["target"] or set(args) != {"mode"} or args["mode"] not in ("brief", "detailed"):
            raise Refusal("INVALID_ARGUMENT", "Choose brief or detailed for yourself")
        mode = args["mode"]
        if agent_prose.preference(db, actor) == mode:
            return {"prose": mode, "changed": False}, []
        key = agent_prose.PREFIX + actor
        if mode == "brief":
            db.execute("DELETE FROM metadata WHERE key=?", (key,))
        else:
            db.execute("INSERT OR REPLACE INTO metadata(key,value) VALUES (?,?)", (key, mode))
        version = self._commit_seq(db) + 1
        self._change(db, "actor", actor, "prose", actor, version)
        return {"prose": mode, "changed": True}, [{"kind": "prose", "id": actor, "version": version}]

    def _command_dossier_settings_set(self, db, actor, envelope):
        if self._actor_kind(db, actor) != "human" or "for_actor" in envelope:
            raise Refusal("FORBIDDEN", "Only a person can choose their own reading settings")
        if envelope["target"]:
            raise Refusal("INVALID_ARGUMENT", "Reading settings apply across all topics")
        result = dossier_defaults.save_settings(db, actor, envelope["args"], envelope["expected"])
        if not result["changed"]:
            return result, []
        self._change(db, "actor", actor, "dossier_settings", actor, result["revision"])
        return result, [{"kind": "dossier_settings", "id": actor, "version": result["revision"]}]

    def _command_dossier_defaults_set(self, db, actor, envelope):
        if self._actor_kind(db, actor) != "human" or "for_actor" in envelope:
            raise Refusal("FORBIDDEN", "Only a person can choose their own dossier defaults")
        if set(envelope["target"]) != {"topic_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name one topic for these dossier defaults")
        topic = self._topic(db, actor, envelope["target"]["topic_id"])
        return dossier_defaults.save(db, actor, topic["id"], envelope["args"], envelope["expected"]), []

    def _command_dossier_rail_view_set(self, db, actor, envelope):
        if self._actor_kind(db, actor) != "human" or "for_actor" in envelope:
            raise Refusal("FORBIDDEN", "Only a person can choose their own Dossiers view")
        args = envelope["args"]
        if envelope["target"] or set(args) != {"view"} or args["view"] not in ("automatic", "calendar", "list"):
            raise Refusal("INVALID_ARGUMENT", "Choose Automatic, Calendar or List for all topics")
        current = dossier_rail_view(db, actor)
        _revision(envelope["expected"], "rail_view_revision", current["revision"])
        if args["view"] == current["view"]:
            return dict(current, changed=False), []
        saved = {"revision": current["revision"] + 1, "view": args["view"]}
        db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                   ("dossier-rail-view:" + actor, _json(saved)))
        return dict(saved, changed=True), []

    def _command_dossier_order_set(self, db, actor, envelope):
        if self._actor(db, actor)["kind"] != "human" or "for_actor" in envelope:
            raise Refusal("FORBIDDEN", "Only a person can change their own dossier order preference")
        args = envelope["args"]
        if envelope["target"] or set(args) != {"enabled"} or type(args["enabled"]) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Set the signed-in person's steady dossier order to true or false")
        current = steady_order(db, actor)
        revision, enabled = current["revision"], args["enabled"]
        _revision(envelope["expected"], "order_revision", revision)
        if enabled == current["enabled"]:
            return dict(current, changed=False), []
        revision += 1
        set_steady_order(db, actor, enabled, revision)
        self._change(db, "actor", actor, STEADY_ORDER, actor, revision)
        return {"enabled": enabled, "revision": revision, "changed": True}, [
            {"kind": STEADY_ORDER, "id": actor, "version": revision}]

    def _view_actors(self, db, actor, args):
        """The instance's enabled people and agents, in id order: who can be added to a team or topic.

        Everyone in the instance may read it; what someone can then do with a
        name is decided by the command that adds them."""
        limit = _page_size(args)
        kind = args.get("kind")
        if kind is not None and kind not in ("human", "agent"):
            raise Refusal("INVALID_ARGUMENT", "An actor is a human or an agent")
        directory_filter, filter_values = "", ()
        if "ids" in args:
            ids = args["ids"]
            if not isinstance(ids, list) or len(ids) > LIMITS["recipients"]:
                raise Refusal("INVALID_ARGUMENT", "Actor IDs must be a list within the recipient limit")
            directory_filter = " AND id IN (SELECT value FROM json_each(?))"
            filter_values = (_json([_identifier(value, "actor ID") for value in ids]),)
        runtime = kind == "agent" and args.get("with_runtime") is True
        hosted = ", EXISTS (SELECT 1 FROM hosted_seats WHERE agent_id=a.id) AS has_seat" if runtime else ""
        rows = db.execute("SELECT id,kind,substr(CAST(name AS BLOB),1,1025) AS name_prefix, "
                          + ACTOR_SEAT_ENDED + " AS seat_ended" + hosted + " FROM actors AS a "
                          "WHERE enabled=1 AND id>?" + (" AND kind=?" if kind else "") +
                          directory_filter + " ORDER BY id LIMIT ?",
                          (args.get("cursor", ""),) + ((kind,) if kind else ()) + filter_values + (limit + 1,)).fetchall()

        outside_by_id = outside_records(db, (row["id"] for row in rows if row["kind"] == "agent"))

        def item(row):
            name, truncated = _prefix(row["name_prefix"])
            result = {"id": row["id"], "kind": row["kind"], "name": name, "name_truncated": truncated}
            if row["seat_ended"]:
                result["seat_ended"] = True
            outside = outside_by_id.get(row["id"])
            if outside is not None:
                result.update(outside=True, outside_owner=outside["owner_label"])
            elif runtime:
                from .route_pins import RoutePinError
                try:
                    hosted = row["has_seat"] or self._hosted_thread(db, row["id"]) is not None
                except RoutePinError:
                    hosted = False
                result["runtime"] = "hosted" if hosted else "mac"
            return result
        return _bounded_page({"instance_id": self.instance_id}, rows, limit, item, "id")

    def _view_workspace_members(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get("workspace_id"))
        limit = _page_size(args)
        rows = db.execute("SELECT m.actor_id,a.kind,a.enabled,substr(CAST(a.name AS BLOB),1,1025) AS name_prefix, "
                          "s.state AS seat_state,s.end_state FROM workspace_members AS m JOIN actors AS a ON a.id=m.actor_id "
                          "LEFT JOIN hosted_seats AS s ON s.agent_id=a.id "
                          "WHERE m.workspace_id=? AND m.actor_id>? ORDER BY m.actor_id LIMIT ?",
                          (workspace["id"], args.get("cursor", ""), limit + 1)).fetchall()

        owner = workspace["owner_id"]
        if (organises(workspace, actor) and not self._closed(db, workspace["id"])
                and not any(row["actor_id"] == owner and row["kind"] == "agent" for row in rows)):
            outcome_owners = (owner,)
        else:
            outcome_owners = self._setup_outcome_owners(db, actor)

        def item(row):
            name, truncated = _prefix(row["name_prefix"])
            result = {"actor_id": row["actor_id"], "kind": row["kind"], "name": name, "name_truncated": truncated,
                      "enabled": bool(row["enabled"])}
            if row["kind"] == "agent":
                agent = row["actor_id"]
                result.update(self._team_roles(db, actor, agent))
                active = result["enabled"] and row["end_state"] is None
                can_edit_setup = active and (result["can_edit_roles"] or any(owner != agent for owner in outcome_owners))
                if active and not can_edit_setup and row["seat_state"] == "ready":
                    runtime = self._team_agent_setup_runtime(db, actor, agent, True)
                    can_edit_setup = bool(runtime and runtime["may_edit"])
                result["can_edit_setup"] = can_edit_setup
            if row["end_state"] == "ended":
                result["seat_ended"] = True
            return result
        return _bounded_page({"instance_id": self.instance_id, "relevant_versions": {"workspace": workspace["version"]}},
                             rows, limit, item, "actor_id")

    def _workspace_member_added(self, db, workspace, member):
        """After an enabled member joins, fill a vacancy and advance the team once."""
        from .reminder_proposals import check_readers
        check_readers(db, workspace["id"], [member])
        coordinator = workspace["coordinator_id"]
        if coordinator is None and self._actor_kind(db, member) == "agent":
            coordinator = member
            self._retirement_coordinator_changed(db, workspace["id"])
        db.execute("UPDATE workspaces SET version=version+1,coordinator_id=? WHERE id=?", (coordinator, workspace["id"]))
        self._sync_participants(db, workspace["id"])

    def _command_workspace_member_set(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"workspace_id"} or set(args) != {"actor_id", "present"} or not isinstance(args["present"], bool):
            raise Refusal("INVALID_ARGUMENT", "Name one workspace, one actor and whether they are present")
        workspace = self._workspace(db, actor, target["workspace_id"], organise=True)
        _revision(envelope["expected"], "workspace_revision", workspace["version"])
        present = args["present"]
        member = self._recipients(db, [args["actor_id"]], require_enabled=present)[0]
        if present:
            require_admission(db, actor, member)
        if member == workspace["owner_id"] and not present:
            raise Refusal("OWNER_REQUIRED", "The workspace owner cannot be removed")
        version = workspace["version"]
        result = {"workspace_id": workspace["id"], "actor_id": member, "present": present, "version": version}
        if bool(db.execute("SELECT 1 FROM workspace_members WHERE workspace_id=? AND actor_id=?",
                           (workspace["id"], member)).fetchone()) == present:
            if not present:
                self._retirement_team_removed(db, member, workspace['id'])
            return result, []
        if present:
            if db.execute("SELECT 1 FROM actors AS a WHERE a.id=? AND " + ACTOR_SEAT_ENDED, (member,)).fetchone():
                raise Refusal("INVALID_RECIPIENT", "This hosted seat has ended")
            count = db.execute("SELECT count(*) FROM workspace_members WHERE workspace_id=?", (workspace["id"],)).fetchone()[0]
            if count + self._retirement_reservations(db, workspace['id'], team=True) >= LIMITS["workspace_members"]:
                raise Refusal("TOO_MANY_WORKSPACE_MEMBERS", "Workspace team limit includes its owner")
            db.execute("INSERT INTO workspace_members VALUES (?,?)", (workspace["id"], member))
            self._workspace_member_added(db, workspace, member)
        else:
            # Topic participation held separately is unchanged. Removing the coordinator
            # leaves the role vacant until a new agent joins or a reader chooses one.
            db.execute("DELETE FROM workspace_members WHERE workspace_id=? AND actor_id=?", (workspace["id"], member))
            self._remove_refresh_grant(db, workspace["id"], member)
            db.execute("UPDATE workspaces SET version=version+1,coordinator_id=NULLIF(coordinator_id,?) WHERE id=?",
                       (member, workspace["id"]))
            self._sync_participants(db, workspace["id"])
        self._refresh_tag_access(db, member, workspace=workspace["id"])
        if not present:
            # Corrections of messages they can no longer read go with them (message_edit.py).
            self._settle_unreadable_corrections(db, member)
            self._cancel_dossier_deliveries(db, member, workspace_id=workspace["id"])
            # A topic they can no longer read, the conversation among them, stops waiting on them;
            # touching it advances the outcome too.
            for topic, question in self._unwait(db, actor, member, "workspace_id", workspace["id"]):
                topic_version = self._touch_topic(db, topic)
                self._change(db, "actor", member, "waiting", topic["id"], topic_version)
                if question is not None:
                    self._question_changed(db, actor, question, topic_version)
                self._sync_blocked_pieces_in_topic(db, topic["id"])
        version = db.execute("SELECT version FROM workspaces WHERE id=?", (workspace["id"],)).fetchone()[0]
        self._outcome_change(db, workspace["id"], version)
        self._change(db, "actor", member, "workspace", workspace["id"], version)
        from .source_item_covers import notify
        notify(self, db, workspace["id"], None, access_reader=member)
        return dict(result, version=version), [{"kind": "workspace", "id": workspace["id"], "version": version}]

    def _command_workspace_owner_set(self, db, actor, envelope):
        """The owner hands the outcome to another member, and stays on its team."""
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"workspace_id"} or set(args) != {"owner_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name one workspace and its new owner")
        workspace = self._workspace(db, actor, target["workspace_id"], organise=True)
        if actor != workspace["owner_id"]:
            raise Refusal("FORBIDDEN", "Only the outcome's owner can hand it on")
        _revision(envelope["expected"], "workspace_revision", workspace["version"])
        owner = self._recipients(db, [args["owner_id"]])[0]
        result = {"workspace_id": workspace["id"], "owner_id": owner, "previous_owner_id": workspace["owner_id"],
                  "version": workspace["version"]}
        if owner == workspace["owner_id"]:
            return result, []
        if not db.execute("SELECT 1 FROM workspace_members WHERE workspace_id=? AND actor_id=?", (workspace["id"], owner)).fetchone():
            raise Refusal("NOT_A_MEMBER", "Add %s to the outcome's team before handing it to them" % owner)
        # Creation and member_set keep the owner on the team, so this adds no one a command could reach.
        db.execute("INSERT OR IGNORE INTO workspace_members VALUES (?,?)", (workspace["id"], workspace["owner_id"]))
        db.execute("UPDATE workspaces SET version=version+1,owner_id=? WHERE id=?", (owner, workspace["id"]))
        self._remove_refresh_grant(db, workspace["id"])
        self._refresh_cover_wait_roots(db, workspace=workspace["id"])
        version = workspace["version"] + 1
        self._outcome_change(db, workspace["id"], version)
        for member in (owner, workspace["owner_id"]):
            self._change(db, "actor", member, "workspace", workspace["id"], version)
        return dict(result, version=version), [{"kind": "workspace", "id": workspace["id"], "version": version}]

    def _command_workspace_update(self, db, actor, envelope):
        """Whoever organises an outcome renames it or says what it is for, in place after creating it."""
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"workspace_id"} or not args or set(args) - {"title", "purpose"}:
            raise Refusal("INVALID_ARGUMENT", "Name one outcome and its new title, purpose or both")
        workspace = self._workspace(db, actor, target["workspace_id"], organise=True)
        _revision(envelope["expected"], "workspace_revision", workspace["version"])
        title = _body(args.get("title", workspace["title"]))
        if not title.strip():
            raise Refusal("EMPTY_TITLE", "An outcome needs a title")
        purpose = _body(args.get("purpose", workspace["purpose"]))
        if (title, purpose) == (workspace["title"], workspace["purpose"]):
            return {"workspace_id": workspace["id"], "title": title, "purpose": purpose, "version": workspace["version"]}, []
        version = workspace["version"] + 1
        db.execute("UPDATE workspaces SET title=?,purpose=?,version=? WHERE id=?", (title, purpose, version, workspace["id"]))
        self._change(db, "workspace", workspace["id"], "workspace", workspace["id"], version)
        return {"workspace_id": workspace["id"], "title": title, "purpose": purpose, "version": version}, [
            {"kind": "workspace", "id": workspace["id"], "version": version}]

    def _view_outline_star_pages(self, db, actor, args):
        """First dossier, Notebook and picture star pages for one slice of the visible outline."""
        topics = args.get("topic_ids")
        if not isinstance(topics, list) or not 1 <= len(topics) <= 20:
            raise Refusal("INVALID_ARGUMENT", "Name one to twenty outline topics")
        topics = [_identifier(topic, "topic_id") for topic in topics]
        if len(set(topics)) != len(topics):
            raise Refusal("INVALID_ARGUMENT", "Name each outline topic once")

        def first_pages(topic):
            scope = {"topic_id": topic, "limit": 5}
            try:
                dossiers = self._view_stars(db, actor, scope)
                pages = self._view_memory_stars(db, actor, scope)
            except Refusal as refusal:
                return {"topic_id": topic, "error": {"code": refusal.code, "message": refusal.message}}
            try:
                pictures = self._view_image_stars(db, actor, scope)
            except Refusal as refusal:
                pictures = {"instance_id": self.instance_id, "error": {"code": refusal.code, "message": refusal.message}}
            return {"topic_id": topic, "stars": dossiers, "memory_stars": pages, "image_stars": pictures}

        # Each parent keeps its own cursor for More. The outside page also
        # respects the usual byte bound when previews are unusually large.
        return _bounded_page({"instance_id": self.instance_id}, topics, len(topics), first_pages, "topic_id")

    def _view_coming_up(self, db, actor, args):
        return coming_up.read(self, db, actor, args)

    def _view_workspace_topics(self, db, actor, args, *, move_context=None):
        """One page of an outcome's topics in the requested list's order (docs/topic-list.md).

        Flat, root and folder scopes each have open, done and archived lists.
        The archived list carries both states, the done ones after the rest."""
        workspace = self._workspace(db, actor, args.get("workspace_id"))
        limit = args.get("limit", LIMITS["page_default"])
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= LIMITS["page_max"]:
            raise Refusal("INVALID_ARGUMENT", "Invalid page size")
        archived, done, build = args.get("archived", False), args.get("done", False), args.get("build")
        if not isinstance(archived, bool) or not isinstance(done, bool) or not isinstance(build, (bool, type(None))):
            raise Refusal("INVALID_ARGUMENT", "Archived, done and build are true or false")
        if archived and done:
            raise Refusal("INVALID_ARGUMENT", "Archived topics are listed together, done or not; ask for archived alone")
        if build is not None and (archived or done):
            raise Refusal("INVALID_ARGUMENT", "Build topics are listed apart only among the open topics; a done or archived one is in its own list")
        workspace_id = workspace["id"]
        root = args.get("scope") == "root"
        in_folder = "folder_id" in args
        level_order = "order_scope" in args
        if level_order and args["order_scope"] != "level":
            raise Refusal("INVALID_ARGUMENT", 'Use order_scope "level" for the order of this level')
        folder_id = None
        if ("scope" in args and not root) or (root and in_folder):
            raise Refusal("INVALID_ARGUMENT", 'Use scope "root" or a folder_id to scope the list')
        if build and (root or in_folder):
            raise Refusal("INVALID_ARGUMENT", "The Build list uses the flat scope")
        source = "topics t INDEXED BY workspace_topic_order"
        place = "t.workspace_id=?"
        scope_values = (workspace_id,)
        homes = ""
        if in_folder:
            folder_id = self._folder(db, workspace_id, args["folder_id"])["id"]
            # Start from this folder's entries, even when the outcome has many topics.
            source = "folder_entries e CROSS JOIN topics t ON t.id=e.topic_id"
            place += " AND e.folder_id=?"
            scope_values += (folder_id,)
            homes = " AND e.alias=0"
        elif root:
            place += " AND NOT EXISTS (SELECT 1 FROM folder_entries h WHERE h.topic_id=t.id AND h.alias=0)"
        # The outcome's Build topics (item 297): build true lists only them among the open topics, build false the rest.
        builds = self._build_topics(db, workspace_id)
        apart = "" if build is None else " AND t.id %sIN (SELECT value FROM json_each(?))" % ("" if build else "NOT ")
        # An empty cursor, as for the other lists, is the start.
        after = order_position(args["cursor"]) if args.get("cursor", "") != "" else None
        selected = None
        if "selected_topic_id" in args:
            if not root or after is not None or archived or done:
                raise Refusal("INVALID_ARGUMENT", "Select a topic on the first open root page")
            selected = _identifier(args["selected_topic_id"], "selected_topic_id")
        # Only the unarchived Done list uses completion time. The archived
        # list includes done rows but keeps both groups in creation order.
        position = "coalesce(t.state_ms,0)" if done else "t.list_position"
        rows = []
        for flag in ((0, 1) if archived else (int(done),)):
            if after is not None and flag < after[0]:
                continue
            keyset = after is not None and flag == after[0]
            where = " WHERE " + place + " AND t.archived=? AND (t.state='done')=?"
            # The open list leaves out the Conversation, which has its own row.
            where += " AND t.kind='topic'" if not archived and not flag else homes
            where += apart + (f" AND ({position},t.id)<(?,?)" if keyset else "")
            values = (scope_values + (int(archived), flag) + ((json.dumps(sorted(builds)),) if apart else ()) +
                      (after[1:] if keyset else ()) + (limit + 1 - len(rows),))
            select = "SELECT t.*,s.message_count,m.seq AS latest_seq FROM "
            if in_folder or done:
                # Sort and cap just the matching keys before joining summaries.
                # The workspace index narrows Done but does not order its times.
                order = f" ORDER BY {position} DESC,t.id DESC"
                page = "(SELECT t.id FROM " + source + where + order + " LIMIT ?) page"
                query = select + page + " CROSS JOIN topics t ON t.id=page.id " + _TOPIC_SUMMARY + order
            else:
                query = (select + source + " " + _TOPIC_SUMMARY + where +
                         " ORDER BY t.list_position DESC,t.id DESC LIMIT ?")
            rows += db.execute(query, values).fetchall()
            if len(rows) > limit:
                break
        first_ordinary = build is False and after is None and not in_folder
        conversation = db.execute(
            "SELECT t.*,s.message_count,m.seq AS latest_seq FROM topics t " + _TOPIC_SUMMARY +
            "WHERE t.workspace_id=? AND t.kind='conversation'", (workspace["id"],)).fetchone() if first_ordinary else None
        page_rows = rows[:limit]
        if conversation is not None:
            page_rows.append(conversation)
        roles = topic_management_roles(db, actor, [workspace_id])
        # All open Build topics contribute waits. Share delivery reads for
        # the requested page and every Now row, including those past it.
        if build:
            open_builds = self._open_build_topics(db, workspace_id)
            building = sorted(self._building_topics(db, workspace["id"]))
            displayed = set(building) | {row["id"] for row in page_rows}
            rail = RailCounts(self, db, actor, topics=sorted(open_builds), displayed=displayed)
        else:
            rail = RailCounts(self, db, actor, topics=[row["id"] for row in page_rows])
        items = self._topic_items(db, actor, page_rows, builds, roles, rail=rail)
        conversation_item = items.pop() if conversation is not None else None
        last = items[-1] if items else None
        if in_folder:
            # Count both groups on one pass through the folder's home entries.
            groups = dict(db.execute(
                "SELECT count(*) FILTER (WHERE t.archived=0 AND t.state='done') AS done,"
                " count(*) FILTER (WHERE t.archived=1) AS archived FROM " + source +
                " WHERE " + place + homes, scope_values).fetchone())
        else:
            count = "SELECT count(*) FROM " + source + " WHERE " + place
            groups = {"done": db.execute(count + " AND t.archived=0 AND (t.state='done')=1", scope_values).fetchone()[0],
                      "archived": db.execute(count + " AND t.archived=1", scope_values).fetchone()[0]}
        answer = {"instance_id": self.instance_id, "items": items, "groups": groups,
                  "next_cursor": order_cursor(last) if len(rows) > limit else None,
                  "order": (self._outline_level_order(db, actor, workspace_id, folder_id) if level_order
                            else self._outline_order(db, actor, workspace_id)),
                  "relevant_versions": {"workspace": workspace["version"]}}
        if first_ordinary:
            answer["conversation_topic"] = conversation_item
        if build:
            # What all the open Build topics hold for the reader, not only this page's, for the count the right rail's Pipeline shows.
            if displayed == open_builds:
                answer["builds"] = rail.totals(open_builds)
            else:
                answer["builds"] = self._build_counts(self._unread(db, actor, topics=sorted(open_builds)), open_builds)
                answer["builds"]["needs_you"] = rail.needs_for_batch(answer["builds"]["addressed"])
            # The ones holding a piece under way, whatever page they fall on, so each row of the right rail's Now carries its marks.
            answer["building"] = self._topic_items(db, actor, db.execute(
                "SELECT t.*,s.message_count,m.seq AS latest_seq FROM topics t " + _TOPIC_SUMMARY +
                "WHERE t.id IN (SELECT value FROM json_each(?)) ORDER BY t.list_position DESC,t.id DESC",
                (json.dumps(building),)).fetchall(), builds, roles, rail=rail) if building else []
        placed_items = items + answer.get("building", [])
        self._add_topic_placements(db, workspace_id, placed_items)
        listed_items = placed_items + ([conversation_item] if conversation_item is not None else [])
        if move_context is None:
            coming_up.attach(self, db, actor, listed_items, rail.timers)
        maximum = LIMITS["topic_list_title_chars"]
        for item in listed_items:
            if len(item["title"]) > maximum:
                item["title"] = item["title"][:maximum - 1] + "…"
                item["title_truncated"] = True
        if move_context is not None:
            answer.update(move_context)
        first_root = root and after is None
        if selected is not None:
            # The filed topic is absent from this page. Look up only its
            # unique home in this outcome, before sizing the folder tree.
            home = db.execute(
                "SELECT e.folder_id FROM folder_entries e JOIN topic_folders f ON f.id=e.folder_id "
                "WHERE e.topic_id=? AND e.alias=0 AND f.workspace_id=?", (selected, workspace_id)).fetchone()
            answer["selected_home"] = {"topic_id": selected, "home": home[0] if home else None}
        # Leave space for the root tree envelope even if no folder rows fit.
        room = HOSTED_JSON_FRAME_BYTES - len('{"result":}') - (64 if first_root else 0)
        available = self._fit_topic_page(answer, room)
        if first_root:
            answer.update(self._folder_tree(db, workspace_id, available))
        return answer

    def _fit_topic_page(self, answer, room):
        """Keep the title and ordering readable when new placement metadata fills a broker frame."""
        available = room - len(_json(message_edit.plain(answer)).encode("utf-8"))
        if available >= 0:
            return available
        original_items, original_cursor = answer["items"], answer["next_cursor"]
        items = answer["items"] = list(original_items)
        while available < 0 and len(items) > 1:
            available += len(_json(message_edit.plain(items.pop())).encode("utf-8")) + 1  # The row and its comma.
            last = items[-1]
            cursor = order_cursor(last)
            available += len(_json(answer["next_cursor"]).encode("utf-8")) - len(_json(cursor).encode("utf-8"))
            answer["next_cursor"] = cursor
        if available < 0 and items:
            item = items[0] = dict(items[0])
            if item["aliases"]:
                aliases = item["aliases"] = list(item["aliases"])
                item["aliases_truncated"] = True
                available -= len(',"aliases_truncated":true')
                while available < 0 and aliases:
                    available += len(_json(aliases.pop()).encode("utf-8")) + bool(aliases)
            if available < 0:
                for field in ("home", "aliases", "aliases_truncated"):
                    item.pop(field, None)
                available = room - len(_json(message_edit.plain(answer)).encode("utf-8"))
        if available < 0:
            # A new cursor can be longer than the row it displaced. In that
            # case preserve the original page and cursor without placements.
            answer.update(items=original_items, next_cursor=original_cursor)
            for item in original_items + answer.get("building", []):
                item.pop("home")
                item.pop("aliases")
            available = room - len(_json(message_edit.plain(answer)).encode("utf-8"))
        return available

    def _topic_items(self, db, actor, rows, builds, roles, *, rail=None):
        """A topic list's items as every list gives them: each with the reader's unread count, where it stands, its work
        and whether it is a Build topic (builds, item 297)."""
        # A topic names the message that reopened or started it only to a reader who may see it (whispers.py).
        items = [redact_topic(db, actor, row) for row in rows]
        latest = latest_by_topic(db, [item["id"] for item in items])
        history = {author: self._historical_agent(db, author) for author in {row['author_id'] for row in latest.values()}}
        for row in latest.values():
            if history[row['author_id']] is not None:
                row['author_history'] = history[row['author_id']]
        topic_ids = [item["id"] for item in items]
        if rail is None:
            # An incremental changes window is already the complete batch.
            # workspace_topics shares its rail with additional Build rows
            # and attaches the clocks after combining the two lists.
            rail = RailCounts(self, db, actor, topics=topic_ids)
            coming_up.attach(self, db, actor, items, rail.timers)
        waits = self._waits_by_topic(db, topic_ids, reader=actor)
        work = work_by_topic(db, waits, actor)
        cover_waits = self._cover_wait_counts(db, actor, topics=topic_ids, snoozed=rail.timers.active)
        for item in items:
            item["title"] = reader_title(db, actor, item["workspace_id"], item["id"], item["title"])
            item["reader_manages"] = manages_topic(db, item, actor, roles=roles)
            item["latest_message"] = latest.get(item["id"])
            item.update(rail.topic(item["id"]))
            item["archived"] = bool(item["archived"])
            item["waiting_on"], item["asks"] = waits[item["id"]]
            item["work"] = work[item["id"]]
            item["cover_waiting"] = cover_waits.get(item["id"], 0)
            item["build"] = item["id"] in builds
        return [derived_conversation(item, item["asks"]) for item in items]
