#!/bin/bash
# publish.sh ITEM ATTEMPT_DIR [--verified-group], or ITEM LANDING_FOLDER --judged.
# Publishes a live release from its landing's own receipts: the dossier's
# Evidence paragraph (dossier_evidence.py), the dossier itself, posted once the release record shows the item, the card
# on the seat's cards page, then the seat's on_live command. land_ordinary.sh runs it once the deploy succeeds; run it
# alone to finish a publication that failed, which reruns no test and no deploy. Each run keeps its own receipts in
# <folder>/publish-<stamp>/ with phases.txt, so a failed publication and its recovery stay apart from the deploy's
# result. A part already done is not done twice: once the dossier's request is saved (<posts>/release-N.post.txt) its
# evidence is read from that request rather than written again, the dossier goes again as that same request under the
# same operation (post_dossier.sh), and a card already on the page is left there.
set -u
. "$(dirname "$0")/kit.sh"
ITEM="$1"; A="$2"; MODE="${3:-}"; POSTS=$(cfg posts) || exit 2
if [ "$MODE" = --judged ]; then
  F=$(cd "$A" && pwd -P) || exit 2
else
  F=$(cd "$A/../.." && pwd -P) || exit 2
fi
REL=$(spec "$F" release) || exit 2
if [ -z "${THESEUS_PUBLICATION_FD:-}" ]; then
  exec /usr/bin/python3 -IB "$K/publication_lock.py" "$F" "$@"
fi
/usr/bin/python3 -IB "$K/publication_lock.py" "$F" || exit 2
unset THESEUS_PUBLICATION_FD
# Only cleanup and its following read should share this open description.
export -n THESEUS_CLEANUP_FD
EVIDENCE=(/usr/bin/python3 -I "$K/dossier_evidence.py" "$ITEM" "$POSTS/dossier-$ITEM.txt" "$A")
if [ "$MODE" = "--verified-group" ]; then
  /usr/bin/python3 -I "$K/release_group.py" verify-publication "$F" "$A" || exit 2
  EVIDENCE+=(--verified-group)
elif [ "$MODE" = --judged ]; then
  [ "$(spec "$F" kind)" = judged-first ] || { echo "STOP: the folder must hold a judged landing"; exit 2; }
  EVIDENCE=(/usr/bin/grep "^Evidence:" "$POSTS/dossier-$ITEM.txt")
else
  [ -z "$MODE" ] || { echo "STOP: unknown publication mode $MODE"; exit 2; }
  [ "$(cat "$A/land.exit" 2>/dev/null)" = 0 ] || { echo "STOP: $A holds no successful deploy (land.exit); nothing to publish"; exit 2; }
fi
PHASES="evidence dossier card"
EXTRA=$(/usr/bin/python3 -I -c '
import json, sys
spec = json.load(open(sys.argv[1]))
items = spec.get("items")
if (
    not isinstance(items, list)
    or not items
    or any(type(item) is not int or item < 1 for item in items)
    or len(set(items)) != len(items)
    or str(items[0]) != sys.argv[2]
):
    sys.exit("STOP: the landing specification names different items")
if "source_piece_ids" in spec:
    if not (2 <= len(items) <= 8):
        sys.exit("STOP: the landing specification names too many group items")
    print(" ".join(map(str, items[1:])))
elif sys.argv[3] == "--judged":
    print(" ".join(map(str, items[1:])))
' "$F/SPEC.json" "$ITEM" "$MODE") || exit 2
EXTRA_ITEMS=()
if [ -n "$EXTRA" ]; then
  IFS=' ' read -r -a EXTRA_ITEMS <<< "$EXTRA"
  for other in "${EXTRA_ITEMS[@]}"; do PHASES="$PHASES card-$other"; done
fi
PHASES="$PHASES on-live verify cleanup"
finish() { phases "$P" $PHASES; seal "$P"; echo "$1"; exit "$2"; }
warm() {
  # A cache read is advisory. Never undo a successful publication for it.
  if ! step "$1" warm-database "" /usr/bin/python3 -IB "$K/warm_database.py" "$2" "$REL" >/dev/null; then
    echo "WARNING: database warm pass incomplete for release $REL. See $1/warm-database.out"
  fi
}
PUBLISHED=no
for marker in "$F"/publish-*/published-release; do
  if [ -f "$marker" ] && [ ! -L "$marker" ] && [ ! -L "$(dirname "$marker")" ] &&
     [ "$(cat "$marker")" = "$REL" ]; then
    PUBLISHED=yes
    break
  fi
done
if [ "$PUBLISHED" = yes ] || [ -e "$F/warm-$REL.started" ]; then
  COMPLETE=$(/usr/bin/python3 -IB "$K/warm_database.py" --completed "$F" "$REL") ||
    { echo "STOP: cannot confirm prior cleanup for release $REL"; exit 2; }
  if [ -n "$COMPLETE" ]; then
    [ "$PUBLISHED" = yes ] || { echo "STOP: missing publication receipt for release $REL"; exit 2; }
    if [ ! -e "$F/warm-$REL.started" ]; then
      if R=$(mktemp -d "$F/warm-recovery-XXXXXX"); then
        warm "$R" "$COMPLETE"
        seal "$R"
      else
        echo "WARNING: cannot save warm recovery receipts for release $REL"
      fi
    fi
    echo "PUBLISHED $ITEM release $REL: already verified and cleaned in $COMPLETE"
    exit 0
  fi
fi
P=$(mktemp -d "$F/publish-$(date '+%Y%m%d-%H%M%S')-XXXXXX") || exit 2
if [ "$PUBLISHED" = no ]; then
  if [ -f "$POSTS/release-$REL.post.txt" ]; then EVIDENCE=(/usr/bin/grep "^Evidence:" "$POSTS/release-$REL.post.txt"); fi
  step "$P" evidence "Evidence:" "${EVIDENCE[@]}" || finish "NOT PUBLISHED $ITEM: evidence; see $P" 3
  step "$P" dossier "posted" bash "$K/post_dossier.sh" "$REL" "$ITEM" || finish "NOT PUBLISHED $ITEM: dossier; see $P" 3
  step "$P" card "on the page:" /usr/bin/python3 -I "$K/cards_add.py" "$ITEM" "$REL" || finish "NOT PUBLISHED $ITEM: card; see $P" 3
  if [ -n "$EXTRA" ]; then
    for other in "${EXTRA_ITEMS[@]}"; do
      step "$P" "card-$other" "on the page:" /usr/bin/python3 -I "$K/cards_add.py" "$other" "$REL" ||
        finish "NOT PUBLISHED $other: card; see $P" 3
    done
  fi
  ON_LIVE=$(cfg on_live)
  if [ -n "$ON_LIVE" ]; then
    # A hook may leave a background child. Give it stdio only, so neither
    # it nor its descendants can keep publication, cleanup or landing locks.
    step "$P" on-live "" /usr/bin/python3 -IB -c '
import os, subprocess, sys
os.environ.pop("LANDING_LOCK_HELD", None)
status = subprocess.call(sys.argv[1:], close_fds=True)
sys.exit(status if status >= 0 else 128 - status)
' bash -c "$ON_LIVE \"\$1\" \"live \$2\"" on-live "$ITEM" "$REL" ||
      finish "NOT PUBLISHED $ITEM: on_live; see $P" 3
  fi
  printf '%s\n' "$REL" > "$P/published-release" || finish "PUBLISHED $ITEM. Could not record publication in $P." 3
fi
step "$P" verify "verified published release" /usr/bin/python3 -I "$K/verify_published_release.py" "$F" "$ITEM" "$REL" "$P/RELEASE-VERIFICATION.json" ||
  finish "PUBLISHED $ITEM. Verification needs attention in $P." 3
CLEANUP=(/usr/bin/python3 -I "$K/cleanup_released_work.py" "$ITEM" "$REL")
[ "$MODE" = --judged ] || CLEANUP+=("$A")
export THESEUS_CLEANUP_FD
step "$P" cleanup "" "${CLEANUP[@]}" ||
  finish "PUBLISHED $ITEM. Cleanup needs attention in $P." 3
printf '%s\n' "$REL" > "$P/postpublication-complete" || finish "PUBLISHED $ITEM. Could not record completed verification and cleanup in $P." 3
warm "$P" "$P"
finish "PUBLISHED $ITEM release $REL: $(cat "$POSTS/release-$REL.id" 2>/dev/null)" 0
