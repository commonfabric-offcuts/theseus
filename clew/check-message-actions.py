"""Give the browser a real printable attachment on a disposable Clew board."""
from base64 import b64decode
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import importlib.util
import json
import sys


def seed(board, checkout):
    pdf = b64decode((checkout / 'tests/fixtures/rail-preview.pdf.b64').read_bytes())
    target = {'media_id': 'route-map'}
    board.command('media.begin', {
        'name': 'Railway map of the northern counties - Saturday.pdf',
        'content_type': 'application/pdf', 'size_bytes': len(pdf),
        'sha256': sha256(pdf).hexdigest(), 'publish_operation_id': 'upload-map'
    }, target, {'media_revision': 0}, actor='worker')
    published = board.store.publish_media('worker', {
        'v': 1, 'instance_id': board.instance, 'operation_id': 'upload-map', 'kind': 'media.publish',
        'target': target, 'args': {}, 'expected': {'media_revision': 1, 'authority': {
            key: board.binding[key] for key in ('authority_id', 'authority_epoch')}},
    }, BytesIO(pdf))
    assert published['status'] == 'committed'
    mid = board.command('message.post', {
        'body': 'Saturday trip', 'attachments': [{'id': 'route-map'}],
        'divergence_reason': 'Synthetic browser check',
    }, {'topic_id': 'orchard'}, actor='worker')['message_id']
    # Give Edit a real owner, revision and lock. The browser can project
    # this same message as either a complete card or a truncated preview.
    words = 'Meet on the north platform. ' * 32 + 'Bring a warm coat.'
    mine = board.command('message.post', {'body': words}, {'topic_id': 'orchard'}, actor='reader')['message_id']
    return dict(mine=mine, words=words, message=board.view('topic_messages', {'topic_id': 'orchard', 'message_ids': [mid]})['items'][0])


if __name__ == '__main__':
    path, scratch, checkout = map(Path, sys.argv[1:])
    sys.path[:0] = [str(checkout), str(checkout / 'tests'), str(path.parent)]
    spec = importlib.util.spec_from_file_location('fixture', path)
    fixture = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fixture)
    with fixture.running(checkout, scratch, fixture.placeholders()) as (server, board):
        print(json.dumps(dict(origin=server.origin, instance=board.instance, **seed(board, checkout))), flush=True)
        sys.stdin.readline()
