"""Publish the saved dossier once and verify it by message ID in the releases topic."""
import json
from pathlib import Path
import re
import subprocess
import sys
from time import monotonic, sleep

sys.path.insert(0, str(Path(__file__).resolve().parent))
import config  # noqa: E402
import read_message  # noqa: E402
from landing_path_reading import _atomic_write  # noqa: E402


def busy(result, topic, instance):
    """Recognize the CLI's plain preflight/write refusals and structured read errors."""
    if result.returncode != 75:
        return False
    diagnostic = result.stderr.strip()
    if not result.stdout.strip():
        return bool(re.fullmatch(r'(?:not recorded )?DATABASE_BUSY:.*', diagnostic))
    if diagnostic:
        return False
    try:
        # The CLI frames records with LF. U+2028 and U+2029 are valid title text.
        rows = [json.loads(line) for line in result.stdout.split('\n') if line.strip()]
    except ValueError:
        return False
    if not rows or any(not isinstance(row, dict) or row.get('instance_id', instance) != instance for row in rows):
        return False
    # A topic read can emit the topic header before the messages view fails.
    if len(rows) == 2 and topic and isinstance(rows[0].get('topic'), dict):
        if rows[0]['topic'].get('id') != topic or {'error', 'items', 'recorded'} & rows[0].keys():
            return False
        rows.pop(0)
    answer = rows[-1]
    error = answer.get('error')
    return (len(rows) == 1 and answer.keys() <= {'v', 'instance_id', 'recorded', 'error'}
            and type(answer.get('v', 1)) is int and answer.get('v', 1) == 1
            and answer.get('recorded', False) is False and isinstance(error, dict)
            and error.get('code') == 'DATABASE_BUSY' and error.get('retryable', True) is True
            and isinstance(error.get('message', ''), str))


class Publication:
    def __init__(self, settings):
        self.profile = Path(settings['profile'])
        self.original = self.profile_version()
        self.cli = config.cli(settings)
        with open(self.profile, 'rb', opener=config._open_profile) as source:
            self.instance = json.loads(source.read(65537))['instance_id']
        if not isinstance(self.instance, str) or not self.instance:
            raise RuntimeError('The selected profile has no instance identity')
        self.deadline = monotonic() + 60

    def profile_version(self):
        # A retry must not follow a replacement profile at the same path.
        info = self.profile.lstat()
        return info.st_dev, info.st_ino, info.st_ctime_ns, info.st_mtime_ns, info.st_size

    def check_profile(self):
        if self.profile_version() != self.original:
            raise RuntimeError('The landing profile changed during dossier publication')

    def run(self, args, body=None):
        """Retry only the current CLI call, never the enclosing publication step."""
        command = self.cli + args
        topic = args[2] if args[:2] == ['--json', 'read'] else None
        while True:
            self.check_profile()
            if monotonic() >= self.deadline:
                raise RuntimeError('Dossier publication exceeded its 60-second budget')
            result = subprocess.run(command, input=body, capture_output=True, text=True)
            self.check_profile()
            if result.returncode == 0:
                if result.stderr:
                    print(result.stderr, end='', file=sys.stderr)
                return result
            print(f'Board exit {result.returncode}\nstdout: {result.stdout}\nstderr: {result.stderr}',
                  file=sys.stderr, flush=True)
            remaining = self.deadline - monotonic()
            if not busy(result, topic, self.instance) or remaining <= 0:
                raise RuntimeError('Dossier publication stopped. Rerun with the same saved operation.')
            sleep(min(0.25, remaining))


def request(board, posts, release, item, topic):
    saved = posts / f'release-{release}.post.txt'
    cursor = posts / f'release-{release}.after'
    after = None
    if saved.exists():
        if not cursor.is_file():
            raise RuntimeError(f'{saved} has no {cursor.name} beside it')
        after = cursor.read_text().strip()
        if not re.fullmatch('[0-9]+', after):
            raise RuntimeError(f'Invalid saved cursor in {cursor}')

    listing = board.run(['releases', '--limit', '20']).stdout
    records = [line for line in listing.splitlines() if line.startswith(f'release {release} ')]
    if len(records) != 1 or not re.search(rf' shipped (?:[0-9]+, )*{item}(?=,|  |$)', records[0]):
        raise RuntimeError(f'record for {release} not showing {item} yet: {records}')

    if after is not None:
        return saved.read_text(), int(after)

    draft = posts / f'dossier-{item}.txt'
    text = draft.read_text().replace('Release NNN is live', f'Release {release} is live')
    if not text.strip() or re.search('_TO_FILL|LENS_RESULT|TBD', text):
        raise RuntimeError(f'{draft} is empty or still holds a placeholder')
    # Save the lower bound first. Later releases can publish before we recover
    # a lost answer, so a rerun must never advance this cursor.
    pattern = re.compile(r' seq ([0-9]+) in ' + re.escape(topic) + ',')
    after = max((int(seq) for f in posts.glob('release-*.id') if f.is_file()
                 for seq in pattern.findall(f.read_text())), default=0)
    _atomic_write(cursor, f'{after}\n'.encode())
    _atomic_write(saved, text.encode())
    return text, after


def publish(settings, release, item):
    posts = Path(settings['posts'])
    seat, topic = settings['seat'], settings['releases_topic']
    board = Publication(settings)
    text, after = request(board, posts, release, item, topic)
    first = re.sub(r'^@[a-z0-9-]+ ', '', text.partition('\n')[0])
    reason = re.sub(r'^\*\*(.*)\*\*$', r'\1', first).removesuffix('.')
    operation = f'{seat}-dossier-{release}-{item}'
    answer = board.run(['post', topic, '--tells', settings['dossier_tells'], '--divergence-reason', reason,
                        '--operation', operation, '-'], text)
    ids = re.findall(r'^posted (m-[0-9a-f]+) in ' + re.escape(topic) + r'(?: |$)', answer.stdout, re.M)
    if len(ids) != 1:
        raise RuntimeError(f'No unique posted message for {operation}. Rerun with the saved request.')
    mid = ids[0]
    message = read_message.find(topic, mid, after, run=board.run, instance=board.instance)
    if not message:
        raise RuntimeError(f'Posted {mid} did not read back in {topic} after {after}')
    _atomic_write(posts / f'release-{release}.readback.json', (json.dumps(message) + '\n').encode())
    seq = message['seq']
    for field, matches in [('id', message['id'] == mid), ('topic', message['topic_id'] == topic),
                           ('author', message['author_id'] == seat), ('readable body', not message['withheld']),
                           ('body', message['body'].rstrip('\n') == text.rstrip('\n')),
                           ('sequence', type(seq) is int and seq > after)]:
        if not matches:
            raise RuntimeError(f'{mid} reads back with a different {field} than the saved request')
    receipt = f'posted {mid} seq {seq} in {topic}, read back'
    _atomic_write(posts / f'release-{release}.id', (receipt + '\n').encode())
    print(receipt)


if __name__ == '__main__':
    try:
        release, item = map(int, sys.argv[1:])
        publish(config.load(), release, item)
    except (KeyError, OSError, RuntimeError, ValueError) as error:
        print(f'STOP: {error}')
        sys.exit(1)
