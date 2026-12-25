#!/bin/bash
# Keep the landing kit's shell entry point. One process owns the elapsed
# budget and the immutable request through lookup, posting and readback.
set -u
. "$(dirname "$0")/kit.sh"
exec /usr/bin/python3 -I "$K/post_dossier.py" "$@"
