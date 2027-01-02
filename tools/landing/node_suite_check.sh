#!/bin/bash
# node_suite_check.sh CARRY_WORKTREE [LIVE_CHECKOUT] [OUT_DIR] [SPEC] [--inherit-env]
# Runs the whole node unit suite on the carry tree and on live, and names any failure the carry adds, any shared
# failure whose cause changed, and any case that passed on live and no longer runs on the carry.
# Receipts in OUT_DIR (a landing names its sealed attempt folder): binding.txt (each path, head and tree, the Node
# executable/version and suite command), <tag>.tap (whole output), <tag>.events.jsonl (case identities and status),
# <tag>.exit (Node's return code), <tag>.fails (names). binding.txt also names the host and result source per side.
# Exit 0: no new failure. Exit 3: new failures (listed). Exit 4: a failure shared with live has a changed cause (listed).
# Exit 5: a case that passed on live is skipped, todo, cancelled or gone on the carry, and SPEC (the landing's SPEC.json)
# names no reason for it in execution_changes (listed; execution_compare.py). Exit 2: a suite did not run to its summary, ran no test, cancelled a case, its
# summary does not add up, its result lines or plan do not match its counts, it ran a fraction of the suite, its summary and its failing identities disagree, node's return code disagrees with its
# summary, or the carry's failure count rose without a named new failure.
set -u
. "$(dirname "$0")/kit.sh"
if [ "${THESEUS_COMPARISON_WRAPPED:-}" != 1 ]; then
  instance=$(cfg instance) || exit 2
  THESEUS_INSTANCE="$instance" exec /usr/bin/python3 -I "$K/../with_comparison.py" /bin/bash "$0" "$@"
fi
CARRY="$1"; LIVE="${2:-$(cfg live)}"
SCRATCH=$(cfg scratch) || exit 2
OUT="${3:-$SCRATCH/node-suite}"; SPEC="${4:-}"; mkdir -p "$OUT" || exit 2
OUT=$(cd "$OUT" && pwd -P) || exit 2
suite_cache="$SCRATCH/node-suite-results"
cache_allowed=yes
suite_launcher=(/usr/bin/env -i)
suite_path() {
  local pending="$1:" entry kept= separator= codex_home="${CODEX_HOME:-}"
  # Codex replaces this shim directory when the runner restarts. Resolve Node
  # through the caller's PATH, then keep the suite environment stable.
  while [ -n "$pending" ]; do
    entry=${pending%%:*}
    pending=${pending#*:}
    if [[ "$codex_home" = /* && "$entry" = "${codex_home%/}/tmp/arg0-macos"/codex-arg0[[:alnum:]][[:alnum:]][[:alnum:]][[:alnum:]][[:alnum:]][[:alnum:]] ]]; then
      continue
    fi
    kept="$kept$separator$entry"
    separator=:
  done
  printf '%s' "$kept"
}
case "${5:-}" in
  '') for key in PATH HOME TMPDIR TMP TEMP LANG LC_ALL LC_CTYPE TZ USER LOGNAME; do
        if value=$(/usr/bin/printenv "$key"); then
          if [ "$key" = PATH ]; then value=$(suite_path "$value"); fi
          suite_launcher+=("$key=$value")
        fi
      done ;;
  --inherit-env) cache_allowed=no; suite_launcher=(/usr/bin/env) ;;
  *) echo "unknown suite option: $5"; exit 2 ;;
esac
suite_node=$(command -v node) && suite_version=$("${suite_launcher[@]}" "$suite_node" --version) || exit 2
suite_argv() {
  local node_path="$1" events="$2"; shift 2
  node_args=(--test --test-reporter=tap --test-reporter-destination=stdout
    --test-reporter=./tools/landing/node_reporter.mjs --test-reporter-destination="$events" "$@")
  argv=("${suite_launcher[@]}" /usr/bin/nice -n 15 "$node_path" "${node_args[@]}")
}
# Bind the same invocation for every tree. The executable is recorded separately, the relative reporter and test
# paths belong to the committed tree, and the evidence destination only controls where the reporter writes.
suite_argv '$NODE' '$EVENTS' 'tests/*.test.mjs'
release_args=("${node_args[@]}")
suite_command=$(printf '%q ' "${argv[@]}")
ch=$(git -C "$CARRY" rev-parse HEAD) && ct=$(git -C "$CARRY" rev-parse "$ch^{tree}") &&
  lh=$(git -C "$LIVE" rev-parse HEAD) && lt=$(git -C "$LIVE" rev-parse "$lh^{tree}") || exit 2
{ printf 'carry %s head %s tree %s\nlive %s head %s tree %s\nnode %s %s\nsuite %s\n' \
    "$CARRY" "$ch" "$ct" "$LIVE" "$lh" "$lt" "$suite_node" "$suite_version" "$suite_command"; date; } > "$OUT/binding.txt" || exit 2
names() { /usr/bin/grep -E "^\s*not ok [0-9]+ - " "$1" | sed -E 's/^\s*not ok [0-9]+ - //; s/ +$//' | sort -u; }
count() { /usr/bin/grep -E "^# $2 [0-9]+$" "$1" | tail -1 | awk '{print $3}'; }
check_side() {
  local tag="$1" dir="$2" rc T P F C SK TD NOTOK RES TOP PLAN EV
  rc=$(cat "$OUT/$tag.exit") && [[ "$rc" =~ ^[0-9]+$ ]] || { echo "invalid Node exit receipt on $tag"; return 2; }
  T=$(count "$OUT/$tag.tap" tests); P=$(count "$OUT/$tag.tap" pass); F=$(count "$OUT/$tag.tap" fail)
  C=$(count "$OUT/$tag.tap" cancelled); SK=$(count "$OUT/$tag.tap" skipped); TD=$(count "$OUT/$tag.tap" todo)
  [ -n "$T" ] && [ -n "$P" ] && [ -n "$F" ] || { echo "node suite did not run to its summary on $tag ($dir; node returned $rc)"; tail -5 "$OUT/$tag.tap"; return 2; }
  [ "$T" -gt 0 ] || { echo "node ran no test on $tag ($dir): an empty suite is not a run"; return 2; }
  [ "$T" = $(( P + F + ${C:-0} + ${SK:-0} + ${TD:-0} )) ] || { echo "node summary does not add up on $tag: tests $T, pass $P, fail $F, cancelled ${C:-0}, skipped ${SK:-0}, todo ${TD:-0}"; return 2; }
  if [ "$F" = 0 ] && [ "${C:-0}" = 0 ]; then [ "$rc" = 0 ] || { echo "node returned $rc on $tag with no failure in its summary"; return 2; }
  else [ "$rc" != 0 ] || { echo "node returned 0 on $tag with $F failures in its summary"; return 2; }; fi
  NOTOK=$(/usr/bin/grep -cE "^\s*not ok [0-9]+ - " "$OUT/$tag.tap")
  # The summary and the body must agree: a failure count needs failing identities, and no failure means none.
  # Node's TAP names every failed or cancelled case on its own not-ok line (the real suite reads 77 of 77 and 40 of 40),
  # so the count of not-ok lines must equal the summary's fail + cancelled; a missing or extra identity refuses.
  # A cancelled case is a run that did not finish: neither tree is read with one.
  [ "${C:-0}" = 0 ] || { echo "node cancelled ${C} case(s) on $tag: not a complete run"; return 2; }
  [ "$NOTOK" = $(( F + ${C:-0} )) ] || { echo "node summary on $tag says $F failed and ${C:-0} cancelled but $NOTOK cases are marked not ok"; return 2; }
  # Every case has its result line, and the plan counts the top-level ones (the real suite: 4938 results, plan 1..4896).
  RES=$(/usr/bin/grep -cE "^\s*(ok|not ok) [0-9]+ - " "$OUT/$tag.tap"); TOP=$(/usr/bin/grep -cE "^(ok|not ok) [0-9]+ - " "$OUT/$tag.tap")
  PLAN=$(/usr/bin/grep -E "^1\.\.[0-9]+$" "$OUT/$tag.tap" | tail -1 | sed -E 's/^1\.\.//')
  [ "$RES" = "$T" ] || { echo "node summary on $tag says $T tests but $RES result lines are present"; return 2; }
  EV=$(/usr/bin/grep -c . "$OUT/$tag.events.jsonl" 2>/dev/null || echo 0)
  [ "$EV" = "$T" ] || { echo "node summary on $tag says $T tests but the case reporter wrote $EV"; return 2; }
  [ -n "$PLAN" ] && [ "$PLAN" = "$TOP" ] || { echo "node plan on $tag (1..${PLAN:-none}) does not count its $TOP top-level results"; return 2; }
  echo "$tag: tests $T pass $P fail $F (node returned $rc; $NOTOK not-ok lines; plan 1..$PLAN)"
}

clean_tree() {
  local dir="$1" tree="$2" status
  status=$(git --no-optional-locks -C "$dir" status --porcelain --untracked-files=normal) &&
    [ -z "$status" ] && [ "$(git -C "$dir" rev-parse 'HEAD^{tree}')" = "$tree" ]
}

cache() {
  /usr/bin/python3 -I "$K/node_suite_cache.py" "$1" "$suite_cache" "$OUT" "$2" "$3" \
    "$suite_node" "$suite_version" "$suite_command" "${4:-}"
}

worker_refusal=
run_side() {
  local tag="$1" dir="$2" tree="$3" head="$4" clean=no detail result rc worker=local-only verified=no
  rm -f "$OUT/$tag.worker.json" || return 2
  record=no
  if [ "$cache_allowed" = no ]; then
    detail="diagnostic environment overrides; reuse disabled"
  elif clean_tree "$dir" "$tree"; then
    clean=yes
    if detail=$(cache restore "$tag" "$tree"); then
      if result=$(check_side "$tag" "$dir") && clean_tree "$dir" "$tree"; then
        echo "$tag host build source cache" >> "$OUT/binding.txt" || return 2
        echo "$result · reused from $detail"
        return 0
      fi
      detail="saved result or checkout failed validation"
    fi
  else
    detail="checkout does not match its clean committed tree"
  fi
  rm -f "$OUT/$tag.events.jsonl" || return 2
  # Only a clean release cache miss can leave this machine. The guarded
  # launcher returns 75 for unavailability and refuses any invalid evidence.
  if [ -n "$worker_refusal" ]; then
    worker=$worker_refusal
  elif [ "$clean" = yes ] && [ -n "$SPEC" ]; then
    worker=$(/usr/bin/python3 -IB "$K/node_worker.py" "$dir" "$OUT" "$tag" "$head" "$tree" \
      "$suite_node" "$suite_version" "${release_args[@]}")
    case $? in
      0) verified=yes ;;
      75) # Only a transient slot conflict merits trying the other side.
          [ "$worker" = busy ] || worker_refusal=$worker ;;
      *) echo "$tag worker comparison refused"; return 2 ;;
    esac
  fi
  if [ "$verified" = yes ]; then
    echo "$tag host worker source fresh" >> "$OUT/binding.txt" || return 2
  else
    echo "$tag host build source fresh worker $worker" >> "$OUT/binding.txt" || return 2
    ( cd "$dir" || exit 2
      suite_argv "$suite_node" "$OUT/$tag.events.jsonl" tests/*.test.mjs
      "${argv[@]}" ) > "$OUT/$tag.tap" 2>&1
    rc=$?
    echo "$rc" > "$OUT/$tag.exit" || return 2
  fi
  result=$(check_side "$tag" "$dir") || { echo "$result"; return 2; }
  if [ "$clean" = yes ]; then
    clean_tree "$dir" "$tree" || { echo "$tag checkout changed during the comparison"; return 2; }
    [ "$verified" = yes ] || record=yes
  fi
  echo "$result · ran fresh (${detail:-saved result unavailable})"
}

run_side carry "$CARRY" "$ct" "$ch" || exit 2
record_carry=$record
run_side live "$LIVE" "$lt" "$lh" || exit 2
record_live=$record
# The whole suite is thousands of cases; a tree that ran a fraction of them is not the suite.
CT=$(count "$OUT/carry.tap" tests); LT=$(count "$OUT/live.tap" tests)
[ "$LT" -ge 1000 ] || { echo "live ran only $LT tests: not the whole suite"; exit 2; }
[ $(( CT * 10 )) -ge $(( LT * 9 )) ] || { echo "the carry ran $CT tests to live's $LT: most of the suite is missing on the carry"; exit 2; }
names "$OUT/carry.tap" > "$OUT/carry.fails"; names "$OUT/live.tap" > "$OUT/live.fails"
NEW=$(comm -23 "$OUT/carry.fails" "$OUT/live.fails")
# A failure count that rose on the carry must be explained by a named new failure.
CF=$(count "$OUT/carry.tap" fail); LF=$(count "$OUT/live.tap" fail)
if [ "$CF" -gt "$LF" ] && [ -z "$NEW" ]; then echo "the carry fails $CF cases to live's $LF but names no new failure; the TAP is not trusted"; exit 2; fi
if [ -n "$NEW" ]; then echo "NEW FAILURES on the carry (not on live):"; echo "$NEW"; exit 3; fi
# A test failing on both trees for different reasons passes a comparison of names; its normalized cause must match too.
/usr/bin/python3 -I "$K/cause_compare.py" "$OUT/carry.tap" "$OUT/live.tap"; CRC=$?
[ "$CRC" = 0 ] || exit 4
# A case that passed on live must still run on the carry; a skip or a lost body adds no failing name.
/usr/bin/python3 -I "$K/execution_compare.py" "$OUT/carry.events.jsonl" "$OUT/live.events.jsonl" ${SPEC:+"$SPEC"}; ERC=$?
[ "$ERC" = 0 ] || exit "$ERC"
[ "$record_carry" != yes ] || cache record carry "$ct" "$ch"
[ "$record_live" != yes ] || cache record live "$lt" "$lh"
echo "no new node failure (live carries $(wc -l < "$OUT/live.fails" | tr -d ' ') known)"
