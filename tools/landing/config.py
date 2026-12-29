"""One seat's landing settings, read from a single JSON file (1196).

Every path a landing step needs that differs from seat to seat or Mac to Mac lives here, so the kit itself holds
none. The file is $THESEUS_LANDING_CONFIG, else ~/.config/theseus/landing.json. config.example.json shows the required keys.

From a shell:  python3 tools/landing/config.py KEY      prints one value ('' for an optional key left out)
               python3 tools/landing/config.py cli      prints the board's CLI as this seat
               python3 tools/landing/config.py --check  names the file it read and refuses on a missing key
"""
from __future__ import annotations

import json
import os
import pwd
import stat
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from shipping_instance import select_instance  # noqa: E402

KEYS = {
    'seat': 'the seat that lands, as the board names it (signs the posts)',
    'profile': "the seat's own profile file for the board's CLI",
    'workspace': 'the board workspace the pipeline lives in',
    'live': 'the live checkout the service runs (its bin/aim-next is the CLI)',
    'instance': "the live instance's folder (its data.sqlite3 and backups/)",
    'work': 'the folder holding one landing folder per item (NNNN-land)',
    'clone': 'the clone where carry worktrees are added',
    'worktrees': 'the folder carry worktrees are created in',
    'scratch': 'scratch space for exports and test runs',
    'remote': 'the push URL of the repository',
    'repo': 'owner/name of the repository on GitHub',
    'release_branch': 'the branch live is released from',
    'coordinator': "the coordinator folder holding the deploy guard files and deploy-trains.json",
    'guard': "the installed deploy tool's guard file in the coordinator folder (deploy-tool-<head>-installed.json)",
    'ship': 'the ship.py whose open_turns() reads hosted turns',
    'posts': 'the folder holding each item\'s dossier-NNNN.txt and card-NNNN.md drafts',
    'cards_note': 'the notebook page the cards are added to',
    'releases_topic': 'the topic dossiers are posted in',
    'dossier_tells': 'who a dossier is addressed to',
}
# A command run with the item and the release once a release is live, for the seat's own bookkeeping.
OPTIONAL = {'on_live': 'a command run as: on_live ITEM "live RELEASE"',
            'cleanup_root': 'the landing seat work directory for declared released copies',
            'archive_root': 'a directory on the optional evidence archive drive',
            'rehearsal_topic': "restrict the rehearsal's search for the newest readable root to this topic",
            'release_chart_cover': 'the existing dossier root that holds the release chart',
            'viewport_chrome': 'Chrome for Testing executable for the required desktop check',
            'viewport_playwright': 'playwright-core package directory for the required viewport checks',
            'viewport_webkit_browsers': 'Playwright browser directory containing WebKit for the phone check'}


def path():
    # Lanes run with HOME pointed at scratch, so the default comes from the account's own home.
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    return Path(os.environ.get('THESEUS_LANDING_CONFIG') or home / '.config' / 'theseus' / 'landing.json')


def load():
    source = path()
    try:
        values = json.loads(source.read_text())
    except FileNotFoundError:
        raise SystemExit('REFUSED: no landing config at %s; copy tools/landing/config.example.json there and fill it' % source)
    except ValueError as error:
        raise SystemExit('REFUSED: the landing config at %s is not JSON: %s' % (source, error))
    if not isinstance(values, dict):
        raise SystemExit('REFUSED: the landing config at %s is not a JSON object' % source)
    try:
        values['instance'] = str(select_instance(values.get('instance')))
    except ValueError as error:
        raise SystemExit('REFUSED: %s' % error) from error
    missing = [key for key in KEYS if not values.get(key)]
    if missing:
        raise SystemExit('REFUSED: the landing config at %s lacks %s' % (source, ', '.join(missing)))
    return values


class BackupMountUnavailable(ValueError):
    """The configured backup volume is not mounted."""


def backup_directory(instance, setting=None, *, create=False):
    instance = Path(instance).resolve(strict=True)
    folder = instance / 'backups' if setting is None else Path(setting)
    if not folder.is_absolute() or folder == Path(folder.anchor) or folder != folder.resolve():
        raise ValueError('The backup directory must be absolute and must not use a symlink')
    if folder.exists() and not folder.is_dir():
        raise ValueError('The backup path must be a directory')
    volumes = Path('/Volumes')
    if setting is not None and volumes in folder.parents:
        mount = volumes / folder.relative_to(volumes).parts[0]
        if not os.path.ismount(mount):
            raise BackupMountUnavailable('SSD not attached: %s' % mount)
    if create:
        folder.mkdir(mode=0o700, exist_ok=True)
    return folder


def backup_setting(values):
    coordinator = values.get('coordinator')
    if coordinator is None:
        return None
    try:
        deploy = json.loads((Path(coordinator) / 'deploy-trains.json').read_text())
    except FileNotFoundError:
        return None
    if Path(deploy['instance']).resolve() != Path(values['instance']).resolve():
        raise ValueError('The deploy config names a different instance')
    if 'backup_root' in deploy and (not isinstance(deploy['backup_root'], str) or not deploy['backup_root']):
        raise ValueError('The deploy config backup_root must be a non-empty path')
    return deploy.get('backup_root')


def get(key):
    if key not in KEYS and key not in OPTIONAL:
        raise SystemExit('REFUSED: %r is not a landing config key; the keys are %s' % (key, ', '.join(list(KEYS) + list(OPTIONAL))))
    return load().get(key) or ''


def cli(values=None):
    """The board's CLI after checking the profile's database against the selected instance."""
    if values is None:
        values = load()
    checked_database(values)
    return ['/usr/bin/python3', '-I', str(Path(values['live']) / 'bin' / 'aim-next'), '--profile', values['profile']]


def checked_database(values):
    """Return the selected path and private profile's instance ID without opening the database."""
    try:
        with open(values['profile'], 'rb', opener=_open_profile) as source:
            info = os.fstat(source.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                raise ValueError('expected a private regular profile owned by this user')
            content = source.read(65537)
        if len(content) > 65536:
            raise ValueError('profile exceeds its size limit')
        profile = json.loads(content.decode('utf-8'))
        database = Path(values['instance']).resolve() / 'data.sqlite3'
        if (not isinstance(profile, dict) or profile.get('v') != 2
                or profile.get('db_path') != str(database) or database.is_symlink()):
            raise ValueError('the landing profile does not bind to the selected instance database')
        if profile.get('actor_id') != values['seat']:
            raise ValueError('the landing profile does not bind to the selected seat')
    except (OSError, ValueError, RuntimeError) as error:
        raise SystemExit('REFUSED: cannot use the landing profile: %s' % error) from error
    return database, profile.get('instance_id')


def _open_profile(path, flags):
    return os.open(path, flags | os.O_NOFOLLOW | os.O_NONBLOCK)


def main(argv):
    if argv == ['--check']:
        load()
        print('landing config %s: all %d keys present' % (path(), len(KEYS)))
        return 0
    if argv == ['cli']:
        print(' '.join(cli()))
        return 0
    if len(argv) != 1:
        raise SystemExit('usage: config.py KEY | cli | --check')
    print(get(argv[0]))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
