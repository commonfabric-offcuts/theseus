#!/bin/bash
# publish.sh ITEM ATTEMPT_DIR [--verified-group|--recover-record], or ITEM LANDING_FOLDER --judged.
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
EVIDENCE=(/usr/bin/python3 -I "$K/dossier_evidence.py" "$ITEM" "$POSTS/dossier-$ITEM.txt" "$A")
if [ "$MODE" = "--verified-group" ]; then
  /usr/bin/python3 -I "$K/release_group.py" verify-publication "$F" "$A" || exit 2
  EVIDENCE+=(--verified-group)
elif [ "$MODE" = --recover-record ]; then
  [ "$#" = 3 ] || { echo "STOP: expected ITEM ATTEMPT --recover-record"; exit 2; }
  EVIDENCE+=(--recover-record)
elif [ "$MODE" = --judged ]; then
  [ "$(spec "$F" kind)" = judged-first ] || { echo "STOP: the folder must hold a judged landing"; exit 2; }
  EVIDENCE=(/usr/bin/grep "^Evidence:" "$POSTS/dossier-$ITEM.txt")
else
  [ -z "$MODE" ] || { echo "STOP: unknown publication mode $MODE"; exit 2; }
  [ "$(cat "$A/land.exit" 2>/dev/null)" = 0 ] || { echo "STOP: $A holds no successful deploy (land.exit); nothing to publish"; exit 2; }
fi
P=$(mktemp -d "$F/publish-$(date '+%Y%m%d-%H%M%S')-XXXXXX") || exit 2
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
PUBLISHED=no
for marker in "$F"/publish-*/published-release; do
  if [ -f "$marker" ] && [ ! -L "$marker" ] && [ ! -L "$(dirname "$marker")" ] &&
     [ "$(cat "$marker")" = "$REL" ]; then
    PUBLISHED=yes
    break
  fi
done
# Recovery rechecks the sealed attempt, Core and the serving release even on a
# retry with a saved request or a completed publication. Neither is authority.
if [ "$MODE" = --recover-record ]; then
  if [ "$PUBLISHED" = yes ] && [ ! -f "$POSTS/release-$REL.post.txt" ]; then
    finish "STOP: a publication marker has no saved request; see $P" 3
  fi
elif [ -f "$POSTS/release-$REL.post.txt" ]; then
  EVIDENCE=(/usr/bin/grep "^Evidence:" "$POSTS/release-$REL.post.txt")
fi
if [ "$PUBLISHED" = no ] || [ "$MODE" = --recover-record ]; then
  step "$P" evidence "Evidence:" "${EVIDENCE[@]}" || finish "NOT PUBLISHED $ITEM: evidence; see $P" 3
fi
# The callback has no operation id. Claim it before invoking it, even if a
# second recovery is racing this one. Only a complete step receipt for that
# claim can close the gap between the callback and the publication marker.
callback_command() {
  CALLBACK=(bash -c "$ON_LIVE \"\$1\" \"live \$2\"" on-live "$ITEM" "$REL")
}
callback_receipt() {
  local prior="$1" file
  [ -n "$ON_LIVE" ] && [ -f "$POSTS/release-$REL.post.txt" ] &&
    [ -d "$CLAIM" ] && [ ! -L "$CLAIM" ] && [ ! -L "$prior" ] || return 1
  for file in "$CLAIM/owner" "$prior"/on-live.{cmd,out,exit}; do
    [ -f "$file" ] && [ ! -L "$file" ] && [ -s "$file" ] || return 1
  done
  cmp -s "$CLAIM/owner" <(printf '%s\n' "$prior") &&
    cmp -s "$prior/on-live.cmd" <(printf '%q ' "${CALLBACK[@]}"; printf '\n') &&
    cmp -s "$prior/on-live.exit" <(printf '0\n')
}
RESUME=no
if [ "$MODE" = --recover-record ] && [ "$PUBLISHED" = no ]; then
  ON_LIVE=$(cfg on_live) || finish "STOP: cannot read on_live; see $P" 3
  callback_command
  CLAIM="$F/recovery-on-live-$REL"
  for cmd in "$F"/publish-*/on-live.cmd; do
    [ -e "$cmd" ] || [ -L "$cmd" ] || continue
    callback_receipt "${cmd%/*}" || finish "STOP: reconcile on_live before retrying; see $cmd" 3
    RESUME=yes
    printf '%s\n' "${cmd%/*}" > "$P/on-live-reused" || finish "STOP: cannot record callback reuse; see $P" 3
  done
  if [ "$RESUME" = no ] && { [ -e "$CLAIM" ] || [ -L "$CLAIM" ]; }; then
    finish "STOP: reconcile incomplete on_live claim before retrying; see $CLAIM" 3
  fi
fi
if [ "$PUBLISHED" = no ] && [ "$RESUME" = no ]; then
  step "$P" dossier "posted" bash "$K/post_dossier.sh" "$REL" "$ITEM" || finish "NOT PUBLISHED $ITEM: dossier; see $P" 3
  step "$P" card "on the page:" /usr/bin/python3 -I "$K/cards_add.py" "$ITEM" "$REL" || finish "NOT PUBLISHED $ITEM: card; see $P" 3
  if [ -n "$EXTRA" ]; then
    for other in "${EXTRA_ITEMS[@]}"; do
      step "$P" "card-$other" "on the page:" /usr/bin/python3 -I "$K/cards_add.py" "$other" "$REL" ||
        finish "NOT PUBLISHED $other: card; see $P" 3
    done
  fi
  if [ "$MODE" != --recover-record ]; then
    ON_LIVE=$(cfg on_live)
    callback_command
  elif [ -n "$ON_LIVE" ]; then
    mkdir "$CLAIM" && printf '%s\n' "$P" > "$CLAIM/owner" ||
      finish "STOP: reconcile on_live claim before retrying; see $CLAIM" 3
  fi
  if [ -n "$ON_LIVE" ]; then
    step "$P" on-live "" "${CALLBACK[@]}" || finish "NOT PUBLISHED $ITEM: on_live; see $P" 3
  fi
fi
if [ "$PUBLISHED" = no ]; then
  printf '%s\n' "$REL" > "$P/published-release" || finish "PUBLISHED $ITEM. Could not record publication in $P." 3
fi
step "$P" verify "verified published release" /usr/bin/python3 -I "$K/verify_published_release.py" "$F" "$ITEM" "$REL" "$P/RELEASE-VERIFICATION.json" ||
  finish "PUBLISHED $ITEM. Verification needs attention in $P." 3
CLEANUP=(/usr/bin/python3 -I "$K/cleanup_released_work.py" "$ITEM" "$REL")
[ "$MODE" = --judged ] || CLEANUP+=("$A")
step "$P" cleanup "" "${CLEANUP[@]}" ||
  finish "PUBLISHED $ITEM. Cleanup needs attention in $P." 3
printf '%s\n' "$REL" > "$P/postpublication-complete" || finish "PUBLISHED $ITEM. Could not record completed verification and cleanup in $P." 3
finish "PUBLISHED $ITEM release $REL: $(cat "$POSTS/release-$REL.id" 2>/dev/null)" 0
