#!/bin/bash
# new_folder.sh ITEM or ITEM-ITEM[-...] (2 to 8 ordered items) creates the corresponding landing folder and records the kit it is made with
# (INPUTS.json, which check_inputs.py holds every landing step to). SPEC.json starts with what the seat's config fills
# (items, wt, guard, kind); the item's own fields (piece, topic, release, title, review, review_head, approved_head,
# pr) are null until written, and carry_ordinary.sh refuses until they are. execution_changes starts empty: each case
# the piece stops on purpose is named there, {"file", "names", "why"}, or the node suite refuses it. Refuses when the
# folder exists.
set -u
. "$(dirname "$0")/kit.sh"
ITEM="${1:-}"; WORK=$(cfg work) || exit 2; F="$WORK/$ITEM-land"
[[ "$ITEM" =~ ^[1-9][0-9]*(-[1-9][0-9]*){0,7}$ ]] || { echo "STOP: name one item or 2 to 8 ordered items"; exit 2; }
/usr/bin/python3 -I - "$ITEM" <<'PY' || exit 2
import sys
items = sys.argv[1].split('-')
if len(set(items)) != len(items):
    sys.exit("STOP: name distinct items")
PY
WORKTREES=$(cfg worktrees) || exit 2
SEAT=$(cfg seat) || exit 2
GUARD=$(cfg guard) || exit 2
[ -e "$F" ] && { echo "STOP: $F exists"; exit 2; }
mkdir -p "$F" || exit 2
/usr/bin/python3 -I "$K/check_inputs.py" --record "$F" || exit 2
/usr/bin/python3 -I - "$F/SPEC.json" "$ITEM" "$WORKTREES/$SEAT-land-$ITEM" "$GUARD" <<'PY' || exit 2
import json, sys
path, item, wt, guard = sys.argv[1:5]
items = [int(number) for number in item.split('-')]
spec = {'items': items, 'wt': wt, 'guard': guard, 'kind': 'ordinary', 'execution_changes': [],
        'cleanup': {'worktrees': [], 'evidence': []}}
spec.update({k: None for k in ('piece', 'topic', 'release', 'title', 'review', 'review_head', 'approved_head', 'pr')})
if len(items) >= 2:
    spec.update(source_piece_ids=[], base=None, source=None, tree=None, files=None)
open(path, 'w').write(json.dumps(spec, indent=1) + '\n')
PY
echo "made $F: fill SPEC.json's null fields and write MERGE-BODY.txt (or let carry_ordinary.sh write it from the review)"
