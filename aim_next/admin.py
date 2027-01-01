from __future__ import annotations

"""Local operator program: schema upgrades, actor registration, release records and their hosted judgments, and starting an older outcome's conversation. Never exposed over HTTP."""

import argparse
import json
import os
from pathlib import Path
import sys
from time import monotonic, sleep

from .authority import AuthorityError
from .contract import Refusal, StoreError, _identifier
from . import journal, media_removal
from .instance_copy import create_dev_copy
from .migrations import migrate
from .profile import ProfileError, load_profile, read_binding, validated_store
from .releases import _commit, _number, release_row
from .store import StoreOpenError
from .store import cli_direct_read, cli_read_wait


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise ValueError(message)


def _parser():
    parser = Parser(prog="aim-next-admin", add_help=False)
    verbs = parser.add_subparsers(dest="verb", parser_class=Parser)
    fresh = verbs.add_parser("bootstrap")
    fresh.add_argument("--roster", required=True)
    fresh.add_argument("--sqlite-build", type=Path)
    fresh.add_argument("--destination", required=True)
    fresh.add_argument("--origin", required=True)
    fresh.add_argument("--codex-executable")
    fresh.add_argument("--template", action="append", default=[])
    start = verbs.add_parser("first-start")
    start.add_argument("--instance-dir", required=True)
    start.add_argument("--rules", required=True)
    upgrade = verbs.add_parser("migrate", add_help=False)
    upgrade.add_argument("--db", required=True)
    upgrade.add_argument("--instance", required=True)
    upgrade.add_argument("--binding", required=True)
    direction = upgrade.add_mutually_exclusive_group()
    direction.add_argument("--to")
    direction.add_argument("--journal-mode", choices=("wal", "delete"))
    actor = verbs.add_parser("add-actor", add_help=False)
    actor.add_argument("--profile", required=True)
    actor.add_argument("--id", required=True)
    actor.add_argument("--kind", required=True)
    actor.add_argument("--name", required=True)
    setup = verbs.add_parser("passkey-setup-link", add_help=False)
    setup.add_argument("--profile", required=True)
    setup.add_argument("--person", required=True)
    setup.add_argument("--origin", required=True)
    passkeys = verbs.add_parser("passkey-list", add_help=False)
    passkeys.add_argument("--profile", required=True)
    passkeys.add_argument("--person", required=True)
    revoke = verbs.add_parser("passkey-revoke", add_help=False)
    revoke.add_argument("--profile", required=True)
    revoke.add_argument("--credential", required=True)
    disable = verbs.add_parser("person-disable", add_help=False)
    disable.add_argument("--profile", required=True)
    disable.add_argument("--person", required=True)
    copy = verbs.add_parser("dev-copy", add_help=False)
    copy.add_argument("--bundle", required=True)
    copy.add_argument("--bundle-digest", required=True)
    copy.add_argument("--destination", required=True)
    release = verbs.add_parser("record-release", add_help=False)
    release.add_argument("--profile", required=True)
    release.add_argument("--record", required=True)
    disk = verbs.add_parser("record-release-disk", add_help=False)
    disk.add_argument("--profile", required=True)
    disk.add_argument("--record", required=True)
    judgment = verbs.add_parser("attach-judgment", add_help=False)
    judgment.add_argument("--profile", required=True)
    judgment.add_argument("--release", type=int, required=True)
    judgment.add_argument("--judgment", dest="record", required=True)
    conversation = verbs.add_parser("conversation-start", add_help=False)
    conversation.add_argument("--profile", required=True)
    conversation.add_argument("--outcome", required=True)
    conversation.add_argument("--coordinator")
    conversation.add_argument("--replaces")
    pipeline = verbs.add_parser("pipeline-import", add_help=False)
    pipeline.add_argument("--profile", required=True)
    pipeline.add_argument("--seed", required=True)
    pipeline.add_argument("--as", dest="actor", required=True)
    checks = verbs.add_parser("checks-import", add_help=False)
    checks.add_argument("--profile", required=True)
    checks.add_argument("--seed", required=True)
    checks.add_argument("--as", dest="actor", required=True)
    run = verbs.add_parser("record-checks", add_help=False)
    run.add_argument("--profile", required=True)
    run.add_argument("--run", dest="seed", required=True)
    run.add_argument("--as", dest="actor", required=True)
    remove = verbs.add_parser("remove-attachments", add_help=False)
    remove.add_argument("--profile", required=True)
    remove.add_argument("--record", required=True)
    remove.add_argument("--plan", action="store_true")
    dimensions = verbs.add_parser("backfill-image-dimensions", add_help=False)
    dimensions.add_argument("--profile", required=True)
    dimensions.add_argument("--after")
    dimensions.add_argument("--limit", type=int, default=32)
    return parser


def _record(path):
    """The release record in a JSON file (docs/releases.md); an unreadable file is refused, not an empty record."""
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise Refusal("INVALID_ARGUMENT", "No readable release record at %s: %s" % (path, error))


def _validate_disk_reading(record):
    """Reject malformed operator input before opening the store for pipeline and deployment checks."""
    fields = {"workspace_id", "release", "commit", "before_bytes", "after_bytes"}
    if not isinstance(record, dict) or set(record) != fields:
        raise Refusal("INVALID_ARGUMENT", "A disk reading names its workspace, release, commit and both available byte counts")
    _identifier(record["workspace_id"], "workspace_id")
    _number(record["release"], "release", 2 ** 31)
    _commit(record["commit"], "commit")
    for field in ("before_bytes", "after_bytes"):
        value = record[field]
        if type(value) is not int or not 0 <= value < 2 ** 53:
            raise Refusal("INVALID_ARGUMENT", "Available disk bytes are nonnegative whole numbers")


def _record_release(profile, record, *, disk=False, stats=None):
    """Retry a fixed release record or cleanup reading against the same binding within one time budget."""
    if disk:
        _validate_disk_reading(record)
    else:
        release_row(record)
    deadline = monotonic() + 60
    while True:
        if stats is not None:
            stats["record_attempts"] += 1
        try:
            # Recheck access on every attempt, without reopening either input file.
            store = validated_store(profile)
            return store.record_release_disk(record) if disk else store.record_release(record)
        except (ProfileError, StoreOpenError) as error:
            if error.code != "DATABASE_BUSY" or not error.retryable:
                raise
            if stats is not None:
                stats["busy_results"] += 1
            remaining = deadline - monotonic()
            if remaining <= 0:
                raise
            wait = min(0.25, remaining)
            if stats is not None:
                stats["retry_waits_ms"].append(round(wait * 1000))
            sleep(wait)
            if monotonic() >= deadline:
                raise


def _run(options, release_stats):
    if options.verb == "bootstrap":
        from .bootstrap import bootstrap

        return bootstrap(options.roster, options.destination, options.origin, options.codex_executable,
                         options.template, sqlite_build_dir=options.sqlite_build)
    if options.verb == "first-start":
        from .first_start import prepare

        argv = prepare(options.instance_dir, options.rules)
        os.execv(argv[0], argv)
    if options.verb == "dev-copy":
        return create_dev_copy(options.bundle, options.bundle_digest, options.destination)
    if options.verb == "migrate":
        profile = read_binding(options.binding)
        if profile.db_path != Path(options.db).resolve() or profile.instance_id != options.instance:
            raise Refusal("BINDING_MISMATCH", "The profile binds another database or instance")
        if options.journal_mode == "wal" and journal.preferred() != "wal":
            raise Refusal("SQLITE_UNSUPPORTED", "Install and verify the managed SQLite runtime before selecting WAL")
        result = migrate(profile.db_path, options.instance, profile.binding, options.to, journal_mode=options.journal_mode)
        if options.to is None and not options.journal_mode:
            result['journal_mode'] = journal.preferred()
        return result
    if options.verb in ("record-release", "record-release-disk"):
        disk = options.verb == "record-release-disk"
        if not disk:
            release_stats.update(record_attempts=0, busy_results=0, retry_waits_ms=[])
        return _record_release(read_binding(options.profile), _record(options.record),
                               disk=disk, stats=None if disk else release_stats)
    profile = load_profile(options.profile)
    if options.verb == "passkey-setup-link":
        return profile.store().make_passkey_setup_link(options.person, profile.actor_id, options.origin)
    if options.verb == "passkey-list":
        return cli_direct_read(profile.store().list_person_passkeys, options.person, profile.actor_id)
    if options.verb == "passkey-revoke":
        return profile.store().revoke_person_passkey(options.credential, profile.actor_id)
    if options.verb == "person-disable":
        return profile.store().disable_passkey_person(options.person, profile.actor_id)
    if options.verb == "attach-judgment":
        return profile.store().attach_judgment(options.release, _record(options.record))
    if options.verb == "conversation-start":
        replaces = [topic for topic in (options.replaces or "").split(",") if topic]
        return profile.store().start_conversation(options.outcome, options.coordinator, replaces)
    if options.verb == "pipeline-import":
        return profile.store().import_pipeline(_record(options.seed), options.actor)
    if options.verb == "checks-import":
        return profile.store().import_checks(_record(options.seed), options.actor)
    if options.verb == "record-checks":
        return profile.store().record_checks(_record(options.seed), options.actor)
    if options.verb == "backfill-image-dimensions":
        return profile.store().backfill_image_dimensions(after=options.after, limit=options.limit)
    if options.verb == "remove-attachments":
        record = _record(options.record)
        if options.plan:
            return {"approval_record": cli_direct_read(media_removal.plan, profile.store(), profile.actor_id, record)}
        return media_removal.remove(profile.store(), profile.actor_id, record)
    return profile.store().register_actor(options.id, options.kind, options.name)


def main(argv=None, *, stdout=None, stderr=None):
    stdout = sys.stdout if stdout is None else stdout
    stderr = sys.stderr if stderr is None else stderr
    try:
        options = _parser().parse_args(argv)
        if options.verb is None or any(not Path(path).is_absolute() for path in (
                getattr(options, "db", "/"), getattr(options, "binding", "/"), getattr(options, "profile", "/"),
                getattr(options, "record", "/"), getattr(options, "seed", "/"),
                getattr(options, "bundle", "/"), getattr(options, "roster", "/"),
                getattr(options, "destination", "/"), getattr(options, "instance_dir", "/"),
                getattr(options, "rules", "/"), getattr(options, "sqlite_build", None) or "/")):
            raise ValueError("absolute paths")
    except ValueError:
        stderr.write("usage: aim-next-admin bootstrap [--sqlite-build /abs/output] --roster /abs/team.json --destination /abs/new-instance --origin HTTPS_ORIGIN [--codex-executable /abs/codex --template NAME=/abs/home]\n"
                     "       aim-next-admin first-start --instance-dir /abs/new-instance --rules /abs/rules.md\n"
                     "       aim-next-admin migrate --db /abs/db --instance ID --binding /abs/profile.json [--to VERSION | --journal-mode wal|delete]\n"
                     "       aim-next-admin add-actor --profile /abs/profile.json --id ID --kind human|agent --name NAME\n"
                     "       aim-next-admin passkey-setup-link --profile /abs/profile.json --person ID --origin HTTPS_ORIGIN\n"
                     "       aim-next-admin passkey-list --profile /abs/profile.json --person ID\n"
                     "       aim-next-admin passkey-revoke --profile /abs/profile.json --credential ID\n"
                     "       aim-next-admin person-disable --profile /abs/profile.json --person ID\n"
                     "       aim-next-admin dev-copy --bundle /abs/backup --bundle-digest SHA256 --destination /abs/new-copy\n"
                     "       aim-next-admin record-release --profile /abs/profile.json --record /abs/release.json\n"
                     "       aim-next-admin record-release-disk --profile /abs/profile.json --record /abs/disk-freed.json\n"
                     "       aim-next-admin attach-judgment --profile /abs/profile.json --release N --judgment /abs/judgment.json\n"
                     "       aim-next-admin conversation-start --profile /abs/profile.json --outcome W [--coordinator NAME] [--replaces T1,T2]\n"
                     "       aim-next-admin pipeline-import --profile /abs/profile.json --seed /abs/seed.json --as ACTOR\n"
                     "       aim-next-admin checks-import --profile /abs/profile.json --seed /abs/checks.json --as ACTOR\n"
                     "       aim-next-admin record-checks --profile /abs/profile.json --run /abs/run.json --as ACTOR\n"
                     "       aim-next-admin remove-attachments --profile /abs/profile.json --record /abs/list.json [--plan]\n"
                     "       aim-next-admin backfill-image-dimensions --profile /abs/profile.json [--after MEDIA_ID] [--limit N]\n")
        return 2
    release_stats = {}
    try:
        with cli_read_wait():
            result, code = dict(_run(options, release_stats), ok=True), 0
    except Refusal as error:
        result, code = {"ok": False, "error": {"code": error.code, "message": error.message, "retryable": False}}, 2
    except (AuthorityError, ProfileError, StoreOpenError) as error:
        retryable = bool(getattr(error, "retryable", False))
        result = {"ok": False, "error": {"code": getattr(error, "code", None) or "PROFILE_UNAVAILABLE",
                                         "message": str(error), "retryable": retryable}}
        code = 75 if retryable else 2
    except (StoreError, OSError) as error:
        result, code = {"ok": False, "error": {"code": "UNCONFIRMED", "message": str(error) or "The outcome could not be confirmed",
                                               "retryable": False}}, 1
    result.update(release_stats)
    stdout.write(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n")
    stdout.flush()
    return code


if __name__ == "__main__":
    sys.exit(main())
