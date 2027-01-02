#!/bin/bash
# The generated systems of run_all.sh, one at a time, as sessions on a real Temporal test server.
# usage: run_temporal.sh <work folder>
#   APPS="cafe_loyalty saas_billing"  only these systems; APPS=all for all 30, default one per kind of limit
#   ITEMS="10 50 100 200"             items per input fact for the scaling runs of ITEMS_APP
#   LIMIT=60                          seconds a session may take; bigger ones of its kind are then skipped
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$1"
WORK="$(cd "$1" && pwd)"
RUN="$WORK/runs/$(date +%Y%m%d-%H%M%S)"
APPDIR="$WORK/apps"
ROOT="$(cd "$HERE/../.." && pwd)"
RULES="$ROOT/regosaga/tests_stress_huge"  # the generator, shared with the test of the rules alone
PY="$ROOT/.venv/bin/python"
ITEMS="${ITEMS:-10 50 100 200}"
ITEMS_APP="${ITEMS_APP:-app09_order_fulfilment}"
export PYTHONPATH="${LIB_SRC:-$ROOT/regosaga/src:$ROOT/temposaga/src}:$HERE:$RULES"
export PYTHONDONTWRITEBYTECODE=1
source "$RULES/cap.sh"
OPA="$(cd "$ROOT" && mise which opa)" || exit 1
export PATH="$(dirname "$OPA"):$PATH"

mkdir -p "$RUN/temporal" "$RUN/build"
git -C "$HERE" rev-parse --short HEAD > "$RUN/commit.txt"
git -C "$HERE" status --short -- "$ROOT/regosaga/src" "$ROOT/temposaga/src" >> "$RUN/commit.txt"
rm -rf "$APPDIR"
"$PY" "$HERE/generate_sessions.py" "$APPDIR" ${APPS:-} > /dev/null || exit 1
echo "results in $RUN"

# session <kind> <name> <app folder> [temporal_run.py options...]
# then, when it did not complete, the same with the limits raised
session() {
  local kind="$1" name="$2" app="$3" out="$RUN/temporal/$2.log"
  shift 3
  capped "$kind" "$name" "$out" 30 "$PY" "$HERE/temporal_run.py" "$app" --limit "$LIMIT" "$@"
  echo "done $name $(date +%T)"
  if ! unfinished "$out" && ! grep -q '"final": true.*"completed": true' "$out"; then
    capped "${kind}_raised" "$name" "$RUN/temporal/${name}_raised.log" 30 \
      "$PY" "$HERE/temporal_run.py" "$app" --limit "$LIMIT" "$@" --relaxed
    echo "done ${name}_raised $(date +%T)"
  fi
}

while read -r app; do
  name=$(basename "$app")
  capped build "$name" "$RUN/build/$name.log" 0 "$PY" "$HERE/run_sessions.py" "$app" static
  if unfinished "$RUN/build/$name.log"; then
    echo '{"skipped": "its build was not finished"}' > "$RUN/temporal/$name.log"
  elif grep -q '^{"exit"' "$RUN/build/$name.log"; then
    echo "not built: $name"
  else
    session system "$name" "$app"
  fi
done < <(by_size "$APPDIR")

if [ -d "$APPDIR/$ITEMS_APP" ]; then
  for n in $ITEMS; do
    session items "${ITEMS_APP}_items_$(printf '%04d' "$n")" "$APPDIR/$ITEMS_APP" --items "$n"
  done
fi

"$PY" "$HERE/summarize_temporal.py" "$RUN/temporal" > "$RUN/summary.md"
ln -sfn "$RUN" "$WORK/latest"
echo "summary: $RUN/summary.md"

# a slow or stalled session is a finding; an app that does not build or a script that crashed is a broken test
broken=$(
  grep -LE '"final": true|^\{"(cut|skipped)"' "$RUN"/temporal/*.log
  grep -lE '"session_problems": [1-9]|Traceback' "$RUN"/build/*.log
)
if [ -n "$broken" ]; then
  echo "look at:" >&2
  echo "$broken" >&2
  exit 1
fi
