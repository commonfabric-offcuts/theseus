#!/bin/bash
# carry_ordinary.sh ITEM APPROVED_HEAD LIVE BRANCH [PR] [--prepare-only]
# Carries an approved ordinary head onto the live commit: merges LIVE into the head in the landing folder's worktree
# (SPEC wt), reuses that verified carry on the same source and base, pushes it to BRANCH (the PR's head branch), and fills SPEC.json (source,
# tree, base, carry, files; pr when given). Then it runs the landing's preflight, so a file the landing may not change
# refuses in seconds. The piece's own tests are the caller's to run on the carry before landing.
# Exit 0: carried and the preflight passed. 2: refused before the carry. 3: a conflict, or the SPEC or merge body
# refused. 4: the push was refused. 5: carried, but the preflight refused.
# 6: carried, but the approved comparison stopped (its receipts are under <folder>/comparisons).
# --prepare-only leaves the approved comparison for the group scheduler.
set +e
. "$(dirname "$0")/kit.sh"
PREPARE_ONLY=no
if [ "${!#}" = "--prepare-only" ]; then
  PREPARE_ONLY=yes
  set -- "${@:1:$#-1}"
fi
ITEM="$1"; HEAD="$2"; LIVE="$3"; BR="$4"; PR="${5:-}"
F="$(cfg work)/$ITEM-land"; REMOTE=$(cfg remote); RB=$(cfg release_branch); CLONE=$(cfg clone); SEAT=$(cfg seat)
[ -f "$F/SPEC.json" ] || { echo "STOP: no $F/SPEC.json; make the folder with new_folder.sh"; exit 2; }
# Every field land.py reads that this script does not fill, checked here so a missing one stops the carry, not a landing.
/usr/bin/python3 -I - "$F/SPEC.json" "$HEAD" <<'PY' || exit 2
import json, sys
s = json.load(open(sys.argv[1]))
missing = [k for k in ('wt', 'piece', 'topic', 'release', 'items', 'title', 'kind', 'approved_head', 'review_head', 'guard', 'review') if not s.get(k)]
if missing:
    sys.exit('STOP: SPEC.json lacks ' + ', '.join(missing))
if s['approved_head'] != sys.argv[2] or s['review_head'] != sys.argv[2]:
    sys.exit('STOP: this carry is of %s, but SPEC.json approves %s and its review was written of %s'
             % (sys.argv[2][:8], s['approved_head'][:8], s['review_head'][:8]))
PY
W=$(spec "$F" wt)
github_fetch() { /usr/bin/python3 -I "$K/github_commands.py" git fetch -q "$REMOTE" "$@"; }
cd "$CLONE" || exit 2
github_fetch "$HEAD" || { echo "STOP: cannot fetch approved head $HEAD"; exit 2; }
github_fetch "$RB" || { echo "STOP: cannot fetch release branch $RB"; exit 2; }
[ "$(git rev-parse FETCH_HEAD)" = "$LIVE" ] || { echo "STOP: $RB is $(git rev-parse FETCH_HEAD | cut -c1-8), not $LIVE"; exit 2; }
KIND=$(spec "$F" kind)
CARRY_MESSAGE="Carry $ITEM onto live"
[ "$KIND" = ordinary ] && CARRY_MESSAGE="$CARRY_MESSAGE [skip ci]"
SAVED=$(spec "$F" carry 2>/dev/null)
SAVED_BASE=$(spec "$F" base 2>/dev/null)
SAVED_TREE=$(spec "$F" tree 2>/dev/null)
REUSED=no
STARTUP_RECEIPT=
PENDING="$F/STARTUP-ARCHIVE-PENDING.json"
PENDING_OLD_CARRY=
PENDING_OLD_BASE=
if [ -f "$PENDING" ]; then
  PENDING_OLD_CARRY=$(/usr/bin/python3 -I -c 'import json,sys; r=json.load(open(sys.argv[1])).get("receipt") or {}; print(r.get("carry") or "")' "$PENDING" 2>/dev/null)
  PENDING_OLD_BASE=$(/usr/bin/python3 -I -c 'import json,sys; r=json.load(open(sys.argv[1])).get("receipt") or {}; print(r.get("base") or "")' "$PENDING" 2>/dev/null)
fi
if [[ "$SAVED" =~ ^[0-9a-f]{40}$ ]] && ! git cat-file -e "${SAVED}^{commit}" 2>/dev/null; then
  github_fetch "$SAVED" 2>/dev/null || github_fetch "$BR" 2>/dev/null || true
fi
if [[ "$PENDING_OLD_CARRY" =~ ^[0-9a-f]{40}$ ]] && ! git cat-file -e "${PENDING_OLD_CARRY}^{commit}" 2>/dev/null; then
  github_fetch "$PENDING_OLD_CARRY" 2>/dev/null || true
fi
restore_carry() {
  [ -d "$W" ] || git worktree add -q --detach "$W" "$1"
  cd "$W" && [ -z "$(git status --porcelain)" ] && git checkout -q --detach "$1" ||
    { echo "STOP: cannot restore the verified carry $1 in $W"; exit 2; }
}
resume_archive() {
  [ -f "$PENDING" ] && [ -z "${RESOLVER:-}" ] && [ "$KIND" = ordinary ] || return 1
  STARTUP_RECEIPT=$(/usr/bin/python3 -I "$K/startup_archive_carry.py" resume "$HEAD" "$LIVE" "$PENDING" "$BR") || exit 3
  [ -n "$STARTUP_RECEIPT" ]
}
if [[ "$SAVED" =~ ^[0-9a-f]{40}$ ]] && [ "$SAVED_BASE" = "$LIVE" ] &&
   [ "$(spec "$F" source 2>/dev/null)" = "$SAVED" ] &&
   [ -n "$SAVED_TREE" ] && [ "$(git rev-parse --verify "${SAVED}^{tree}" 2>/dev/null)" = "$SAVED_TREE" ] &&
   { { [ "$SAVED" = "$HEAD" ] && git merge-base --is-ancestor "$LIVE" "$SAVED"; } ||
     [ "$(git rev-parse "${SAVED}^@" 2>/dev/null)" = "$HEAD"$'\n'"$LIVE" ]; }; then
  restore_carry "$SAVED"
  REUSED=yes
  echo "Reusing carry $SAVED on the same approved head and live base"
elif resume_archive; then
  PENDING_CARRY=$(/usr/bin/python3 -I -c 'import json,sys; print(json.loads(sys.argv[1])["carry"])' "$STARTUP_RECEIPT") || exit 3
  restore_carry "$PENDING_CARRY"
  echo "Reusing staged archive carry $PENDING_CARRY on the same approved head and live base"
else
  [ -d "$W" ] || git worktree add -q --detach "$W" "$HEAD"
  cd "$W" && git checkout -q --detach "$HEAD" && git reset -q --hard "$HEAD" || { echo "STOP: cannot check out $HEAD in $W"; exit 2; }
  git -c user.name="$SEAT" -c user.email="$SEAT@theseus.local" merge -q --no-edit -m "$CARRY_MESSAGE" "$LIVE" > "$F/carry-merge.out" 2>&1; MERGE=$?
  C=$(git diff --name-only --diff-filter=U --)
  [ "$MERGE" = 0 ] || [ -n "$C" ] || { echo "STOP: merging live into $HEAD failed with no conflict (git exit $MERGE); see $F/carry-merge.out"; exit 3; }
  if [ -n "$C" ]; then
    if [ "$C" = web/startup-modules.json.gz ] && [ -z "${RESOLVER:-}" ] && [ "$KIND" = ordinary ]; then
      STARTUP_RECEIPT=$(/usr/bin/python3 -I "$K/startup_archive_carry.py" prepare "$HEAD" "$LIVE") ||
        { git merge --abort; exit 3; }
      git -c user.name="$SEAT" -c user.email="$SEAT@theseus.local" commit -q -m "$CARRY_MESSAGE" ||
        { echo "STOP: commit after archive regeneration failed"; git merge --abort; exit 3; }
      STARTUP_RECEIPT=$(/usr/bin/python3 -I "$K/startup_archive_carry.py" seal "$HEAD" "$LIVE" "$(git rev-parse HEAD)" "$STARTUP_RECEIPT" "$PENDING" "$BR") ||
        exit 3
      echo "Regenerated and checked the startup archive on $LIVE"
    elif [ -n "${RESOLVER:-}" ]; then
      for f in $C; do /usr/bin/python3 -I "$RESOLVER" "$f" || { echo "UNRESOLVED $f"; git merge --abort; exit 3; }; git add "$f"; done
      git -c user.name="$SEAT" -c user.email="$SEAT@theseus.local" commit -q -m "$CARRY_MESSAGE" || { echo "STOP: commit after resolution failed"; git merge --abort; exit 3; }
      echo "resolved: $(echo $C | tr '\n' ' ') with $RESOLVER"
    else
      echo "CONFLICT: $(echo $C | tr '\n' ' '); resolve with RESOLVER=<script> or by hand, then rerun"; git merge --abort; exit 3
    fi
  fi
fi
NEW=$(git rev-parse HEAD); echo "carry $NEW parents $(git log -1 --format=%p)"; git diff --stat "$LIVE" HEAD | tail -1
# Check MERGE-BODY.txt before pushing so a refused trailer neither strands an unrecorded remote head nor overwrites SPEC.json.
/usr/bin/python3 -I - "$F/SPEC.json" <<'PY' || { echo "NOT CARRIED: $ITEM's merge body refused above; SPEC.json and $BR are unchanged"; exit 3; }
import json, os, subprocess, sys
p = sys.argv[1]; d = json.load(open(p))
body = os.path.join(os.path.dirname(p), 'MERGE-BODY.txt')
want = 'Pipeline: ' + ', '.join(str(i) for i in d['items'])
if os.path.exists(body):
    parsed = subprocess.run(['git', 'interpret-trailers', '--parse', body], capture_output=True, text=True, check=True).stdout.strip()
    if parsed.startswith('Pipeline:') and parsed != want:
        print('STOP: MERGE-BODY.txt ends with', repr(parsed), 'but this landing is', want, '- correct the body before landing'); sys.exit(3)
PY
git push -q "$REMOTE" "${NEW}:refs/heads/$BR" > "$F/carry-push.out" 2>&1; PUSH=$?
[ "$PUSH" = 0 ] || { /usr/bin/grep -vE "^remote:|^$" "$F/carry-push.out" | head -3; echo "STOP: the push of $NEW to $BR was refused (git exit $PUSH); SPEC.json is unchanged"; exit 4; }
# land.py refuses unless SPEC files equals the number of paths the carry changes against live.
/usr/bin/python3 -I - "$F/SPEC.json" "$NEW" "$(git rev-parse HEAD^{tree})" "$LIVE" "$PR" "$(git diff --name-only "$LIVE" HEAD | wc -l | tr -d ' ')" "$REUSED" "$STARTUP_RECEIPT" <<'PY'
import json, os, re, subprocess, sys
from tempfile import NamedTemporaryFile
p, src, tree, base, pr, files = sys.argv[1:7]; d = json.load(open(p))
body = os.path.join(os.path.dirname(p), 'MERGE-BODY.txt')
want = 'Pipeline: ' + ', '.join(str(i) for i in d['items'])
body_notice = None
body_text = None
if not os.path.exists(body):
    body_text = re.sub(r'^(@[a-z0-9-]+ )+', '', (d.get('review') or d['title']).strip()) + '\n\n' + want + '\n'
    body_notice = ('MERGE-BODY.txt written from the review',)
else:
    parsed = subprocess.run(['git', 'interpret-trailers', '--parse', body], capture_output=True, text=True, check=True).stdout.strip()
    if parsed.startswith('Pipeline:') and parsed != want:
        print('STOP: MERGE-BODY.txt ends with', repr(parsed), 'but this landing is', want, '- correct the body before landing'); sys.exit(3)
    elif parsed != want:
        body_text = open(body).read().rstrip('\n') + '\n\n' + want + '\n'
        body_notice = ('MERGE-BODY.txt: trailer set to', want)
d.update({'source': src, 'tree': tree, 'base': base, 'carry': src, 'files': int(files)})
reused, startup = sys.argv[7:9]
if startup:
    d['startup_archive'] = json.loads(startup)
elif reused != 'yes':
    d.pop('startup_archive', None)
if pr: d['pr'] = int(pr)
with NamedTemporaryFile(mode='w', dir=os.path.dirname(p), prefix='carry-spec-', delete=False) as draft:
    try:
        draft.write(json.dumps(d, indent=1) + '\n')
        draft.flush()
        os.fsync(draft.fileno())
        os.replace(draft.name, p)
    finally:
        if os.path.exists(draft.name):
            os.unlink(draft.name)
print('SPEC:', 'source', src[:8], 'base', base[:8], 'release', d['release'], 'pr', d.get('pr'), 'piece', d['piece'])
if body_text is not None:
    open(body, 'w').write(body_text)
    print(*body_notice)
PY
[ $? -eq 0 ] || { echo "NOT CARRIED: $ITEM's SPEC or merge body refused above; the carry $NEW is pushed to $BR"; exit 3; }
if [ -n "$STARTUP_RECEIPT" ] || { [ -f "$PENDING" ] && [ "$PENDING_OLD_BASE" != "$LIVE" ]; }; then
  rm -f "$PENDING"
fi
if [ "$REUSED" != yes ] && [ "$KIND" = ordinary ]; then
  REPLACED_CARRIES=()
  [[ "$SAVED" =~ ^[0-9a-f]{40}$ ]] && [ "$SAVED" != "$NEW" ] && REPLACED_CARRIES+=("$SAVED:$SAVED_BASE")
  [[ "$PENDING_OLD_CARRY" =~ ^[0-9a-f]{40}$ ]] && [ "$PENDING_OLD_CARRY" != "$NEW" ] &&
    REPLACED_CARRIES+=("$PENDING_OLD_CARRY:$PENDING_OLD_BASE")
  [ "${#REPLACED_CARRIES[@]}" -eq 0 ] ||
    /usr/bin/python3 -I "$K/github_commands.py" --cancel-replaced-carry "$F" "$NEW" "$LIVE" "${REPLACED_CARRIES[@]}"
fi
echo "CARRIED $ITEM $(date '+%-I:%M %p'): $NEW on $BR"
/usr/bin/python3 -I "$K/land.py" "$F" --preflight --record-landing-path > "$F/carry-preflight.out" 2>&1; PRE=$?
/usr/bin/grep -E "^(PREFLIGHT OK|STOP|AssertionError|RUNNER POLICY)" "$F/carry-preflight.out" | head -3
[ "$PRE" = 0 ] && /usr/bin/grep -q "^PREFLIGHT OK" "$F/carry-preflight.out" || { echo "STOP: carried, but the preflight refused (exit $PRE); see $F/carry-preflight.out"; exit 5; }
[ "$PREPARE_ONLY" = no ] || exit 0
mkdir -p "$F/comparisons" || exit 6
comparison=$(mktemp -d "$F/comparisons/compare-XXXXXXXX") || exit 6
step "$comparison" node-suite "" /usr/bin/python3 -I "$K/../lane_lock.py" run --label "$ITEM approved Node comparison" -- \
    /usr/bin/python3 -I "$K/compare_ordinary.py" "$F" "$comparison/node-suite-tap" --early
RC=$?
tail -5 "$comparison/node-suite.out"
seal "$comparison"
[ "$RC" = 0 ] || { echo "STOP: carried, but Node comparison stopped; see $comparison"; exit 6; }
