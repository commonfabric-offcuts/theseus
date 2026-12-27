from __future__ import annotations

"""Keep overlapping publication attempts out of the same landing folder."""

from contextlib import contextmanager
import fcntl
import os
from pathlib import Path
import sys


@contextmanager
def publication_lock(folder):
    fd = os.open(folder / '.publication.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield fd
    finally:
        os.close(fd)


def main(folder, args):
    if args:
        with publication_lock(folder) as fd:
            # Replace this process, preserving both this lease and the landing
            # wrapper's descriptors all the way through cleanup and warming.
            os.set_inheritable(fd, True)
            os.environ['THESEUS_PUBLICATION_FD'] = str(fd)
            os.execv('/bin/bash', ['/bin/bash', str(Path(__file__).with_name('publish.sh')), *args])
    fd = int(os.environ['THESEUS_PUBLICATION_FD'])
    if fd < 3 or not os.path.samestat(os.fstat(fd), (folder / '.publication.lock').lstat()):
        raise ValueError('wrong publication lock')
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)


if __name__ == '__main__':
    try:
        main(Path(sys.argv[1]), sys.argv[2:])
    except BlockingIOError:
        sys.exit('STOP: another publication is in progress for this landing')
    except (OSError, ValueError, KeyError) as error:
        sys.exit('STOP: cannot hold the publication lock: %s' % error)
