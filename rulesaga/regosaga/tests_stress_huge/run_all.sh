#!/bin/bash
# Generates the 30 systems, measures their rules one at a time, then runs the engine probes.
# usage: run_all.sh <work folder>
#   APPS="cafe_loyalty saas_billing"  only these systems; APPS=all for all 30, default one per kind of limit (probes of the others are skipped)
#   LIB_SRC=<folder>                  the library under test, default the src folder of regosaga
#   LIMIT=60                          seconds one test may take; bigger ones of its kind are then skipped
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$1"
WORK="$(cd "$1" && pwd)"
RUN="$WORK/runs/$(date +%Y%m%d-%H%M%S)"
APPDIR="$WORK/apps"
ROOT="$(cd "$HERE/../.." && pwd)"
PY="$ROOT/.venv/bin/python"
export PYTHONPATH="${LIB_SRC:-$ROOT/regosaga/src}:$HERE"
export PYTHONDONTWRITEBYTECODE=1
source "$HERE/cap.sh"
OPA="$(cd "$ROOT" && mise which opa)" || exit 1
export PATH="$(dirname "$OPA"):$PATH"

mkdir -p "$RUN/results" "$RUN/probes"
git -C "$HERE" rev-parse --short HEAD > "$RUN/commit.txt"
git -C "$HERE" status --short -- "$ROOT/regosaga/src" >> "$RUN/commit.txt"
rm -rf "$APPDIR"
"$PY" "$HERE/generate.py" "$APPDIR" ${APPS:-} > /dev/null || exit 1
echo "results in $RUN"

while read -r app; do
  name=$(basename "$app")
  out="$RUN/results/$name"
  capped static "$name" "$out.static" 0 "$PY" "$HERE/run.py" "$app" static
  capped runtime "$name" "$out.runtime" 0 "$PY" "$HERE/run.py" "$app" runtime
  echo "done $name $(date +%T)"
done < <(by_size "$APPDIR")

# probe <mode> <app> [numbers...]
probe() {
  local mode="$1" name="$2"
  shift 2
  [ -d "$APPDIR/$name" ] || return 0
  capped "$mode" "$name $*" "$RUN/probes/${mode}_$name.log" 0 "$PY" "$HERE/probe.py" "$mode" "$APPDIR/$name" "$@"
  echo "done probe $mode $name $*"
}
probe split app20_kyc_aml
probe split app27_core_banking
for count in 10 50 100 200 400; do probe items app09_order_fulfilment "$count"; done

"$PY" "$HERE/summarize.py" "$RUN/results" > "$RUN/summary.md"
ln -sfn "$RUN" "$WORK/latest"
echo "summary: $RUN/summary.md"

# a slow or stalled system is a finding; a script that crashed or an app that lint refuses is a broken test
broken=$(
  grep -l Traceback "$RUN"/results/* "$RUN"/probes/{split,items}_* 2>/dev/null
  grep -lE '"(lint_graph|standards|type)_problems": [1-9]|"load_problems": \["' "$RUN"/results/*.static 2>/dev/null
)
if [ -n "$broken" ]; then
  echo "BROKEN, look at:" >&2
  echo "$broken" >&2
  exit 1
fi
