from __future__ import annotations

"""Exercise the verifier in a fresh copy of the kit that preceded Release 1212."""

import json
from pathlib import Path
import sys
from unittest.mock import Mock


def main(kit, deployment, head):
    sys.path.insert(0, str(Path(kit) / 'tools/landing'))
    import verify_published_release as verification
    from aim_next import web_build

    settings = json.loads(Path(deployment).read_text())
    live = Path(settings['live'])
    old = web_build.load(live / 'web')
    proof = dict(kit_loader=web_build.__file__, kit_stamp=old.stamp, kit_modules=len(old.startup_modules))
    load = verification.released_build

    def observe_loader(path):
        manifest = load(path)
        proof['released_loader'] = manifest['loader']
        return manifest

    verification.released_build = observe_loader
    record = {'release': 1212, 'commit': head}
    recorder = Mock()
    recorder.view.return_value = {'release': record, 'runner': {'live': True, 'state': 'running'}}
    verification.read_command = Mock(return_value=head + '\trefs/heads/release\n')
    try:
        proof['runtime'] = verification.current_service(settings, recorder, record, live)
    except verification.Refused as error:
        proof['refusal'] = str(error)
    print(json.dumps(proof))


if __name__ == '__main__':
    main(*sys.argv[1:])
