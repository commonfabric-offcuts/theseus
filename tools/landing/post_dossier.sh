#!/bin/bash
# post_dossier.sh RELEASE ITEM: posts <posts>/dossier-ITEM.txt as the dossier of RELEASE once the release record shows
# ITEM shipped in it, then reads the posted message back from the board.
# The request is saved before it is sent, as <posts>/release-RELEASE.post.txt, and goes under the operation id
# <seat>-dossier-RELEASE-ITEM. A run that dies after Core recorded the post, but before this script saw the answer, is
# finished by running it again: the saved request goes again, unchanged, under the same id, and Core answers with the
# message it recorded, so a recovery never posts twice (the CLI refuses a different request under that id).
# The message is then found by its id in the releases topic (read_message.py), read forward from release-RELEASE.after.
# That seq is saved with the request, before its first send, as the highest seq any read-back had recorded then: each of
# those messages existed before this one, so the bound stays below it whatever other releases publish meanwhile. It must be the seat's, in that topic, readable, with the whole saved text as its body.
# <posts>/release-RELEASE.id ("posted MESSAGE seq SEQ in TOPIC, read back") is written only from that read.
set -u
. "$(dirname "$0")/kit.sh"
N="$1"; ITEM="$2"; D=$(cfg posts) || exit 2; F="$D/dossier-$ITEM.txt"; TOPIC=$(cfg releases_topic); SEAT=$(cfg seat)
CLI_ARGS=$(cfg cli) || exit 2
read -r -a AN <<< "$CLI_ARGS"
SAVED="$D/release-$N.post.txt"
REC=$("${AN[@]}" releases --limit 20 2>&1 | /usr/bin/grep -E "^release $N ")
echo "$REC" | /usr/bin/grep -qE "shipped ([0-9]+, )*$ITEM(,|\$)" || { echo "record for $N not showing $ITEM yet: [$REC]"; exit 1; }
if [ -f "$SAVED" ]; then
  echo "sending the saved request $SAVED again, unchanged"
  [ -f "$D/release-$N.after" ] || { echo "STOP: $SAVED has no release-$N.after beside it, so its message cannot be found; read the releases topic by hand"; exit 1; }
else
  [ -f "$F" ] || { echo "no dossier file $F for release $N (item $ITEM)"; exit 1; }
  sed "s/Release NNN is live/Release $N is live/" "$F" > "$SAVED.new"
  /usr/bin/grep -qE "_TO_FILL|LENS_RESULT|TBD" "$SAVED.new" && { echo "REFUSED: $F still holds a placeholder:"; /usr/bin/grep -nE "_TO_FILL|LENS_RESULT|TBD" "$SAVED.new"; rm -f "$SAVED.new"; exit 1; }
  for f in "$D"/release-*.id; do [ -f "$f" ] && cat "$f"; done | /usr/bin/grep -oE " seq [0-9]+ in $TOPIC," | awk '{print $2}' | sort -n | tail -1 > "$D/release-$N.after.new"
  [ -s "$D/release-$N.after.new" ] || echo 0 > "$D/release-$N.after.new"
  mv "$D/release-$N.after.new" "$D/release-$N.after" && mv "$SAVED.new" "$SAVED" || { echo "STOP: cannot save the request"; exit 1; }
fi
REASON=$(head -1 "$SAVED" | sed -E 's/^@[a-z0-9-]+ //; s/^\*\*(.*)\*\*$/\1/; s/\.$//')
OUT=$("${AN[@]}" post "$TOPIC" --tells "$(cfg dossier_tells)" --divergence-reason "$REASON" --operation "$SEAT-dossier-$N-$ITEM" - < "$SAVED" 2>&1)
MID=$(echo "$OUT" | /usr/bin/grep -oE "^posted m-[0-9a-f]+" | head -1 | sed 's/^posted //')
[ -n "$MID" ] || { echo "$OUT" | tail -2; echo "STOP: the post answered with no message; run this again, which sends the saved request under the same operation"; exit 1; }
/usr/bin/python3 -I "$K/read_message.py" "$TOPIC" "$MID" "$(cat "$D/release-$N.after")" > "$D/release-$N.readback.json" 2>&1 || { cat "$D/release-$N.readback.json"; echo "STOP: posted $MID, but it did not read back; run this again"; exit 1; }
# The check's refusal is its output, so it is shown; on a match the output is the seq alone.
SEQ=$(/usr/bin/python3 -I - "$D/release-$N.readback.json" "$MID" "$TOPIC" "$SEAT" "$SAVED" 2>&1 <<'PY'
import json, sys
message = json.load(open(sys.argv[1]))
mid, topic, seat, saved = sys.argv[2:6]
text = open(saved, encoding='utf-8').read()
wrong = [what for what, same in (('id', message['id'] == mid), ('topic', message['topic_id'] == topic), ('author', message['author_id'] == seat),
                                 ('readable body', not message['withheld']), ('body', message['body'].rstrip('\n') == text.rstrip('\n'))) if not same]
if wrong:
    sys.exit('STOP: %s reads back with a different %s than the saved request' % (mid, ', '.join(wrong)))
print(message['seq'])
PY
) || { echo "$SEQ"; exit 1; }
echo "posted $MID seq $SEQ in $TOPIC, read back" | tee "$D/release-$N.id"
