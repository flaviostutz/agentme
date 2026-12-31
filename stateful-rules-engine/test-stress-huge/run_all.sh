#!/bin/bash
# Generates the 30 systems, measures them one at a time, then runs the probes and the Temporal server runs.
# usage: run_all.sh <work folder>
#   APPS="cafe_loyalty saas_billing"  only these systems (probes of the others are skipped)
#   LIB_SRC=<folder>                  the library under test, default ../lib/src
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$1"
WORK="$(cd "$1" && pwd)"
RUN="$WORK/runs/$(date +%Y%m%d-%H%M%S)"
APPDIR="$WORK/apps"
PY="$HERE/../.venv/bin/python"
export PYTHONPATH="${LIB_SRC:-$HERE/../lib/src}:$HERE"
export PYTHONDONTWRITEBYTECODE=1
OPA="$(cd "$HERE/../lib" && mise which opa)" || exit 1
export PATH="$(dirname "$OPA"):$PATH"

mkdir -p "$RUN/results" "$RUN/probes" "$RUN/temporal"
git -C "$HERE" rev-parse --short HEAD > "$RUN/commit.txt"
git -C "$HERE" status --short -- ../lib/src >> "$RUN/commit.txt"
rm -rf "$APPDIR"
"$PY" "$HERE/generate.py" "$APPDIR" ${APPS:-} > /dev/null || exit 1
echo "results in $RUN"

# phase <output file> <seconds> <command...>
phase() {
  local out="$1" limit="$2"
  shift 2
  timeout "$limit" "$@" > "$out" 2>&1 || echo "{\"exit\": $?}" >> "$out"
}

for app in "$APPDIR"/*; do
  name=$(basename "$app")
  out="$RUN/results/$name"
  phase "$out.static" 900 "$PY" "$HERE/run.py" "$app" static
  phase "$out.runtime" 1500 "$PY" "$HERE/run.py" "$app" runtime
  phase "$out.happy" 600 "$PY" "$HERE/run.py" "$app" dry happy
  if grep -q '"completed": true' "$out.happy"; then
    phase "$out.faults" 600 "$PY" "$HERE/run.py" "$app" dry faults
    phase "$out.reject" 600 "$PY" "$HERE/run.py" "$app" dry reject
  else
    # what would happen with the limits raised
    phase "$out.relaxed" 700 "$PY" "$HERE/run.py" "$app" dry happy --relaxed
  fi
  echo "done $name $(date +%T)"
done

# how long the real lint command takes, scenarios included
for name in app04_hotel_booking app09_order_fulfilment app14_real_estate; do
  [ -d "$APPDIR/$name" ] || continue
  args=(--catalog "$name.models:MODELS" --rules "$name" --connectors "$name.connectors:CONNECTORS")
  (
    cd "$APPDIR/$name" || exit
    "$PY" -m stateful_rules.adapters.cli build "${args[@]}" > "$RUN/probes/lint_$name.log" 2>&1
    start=$(date +%s)
    timeout 180 "$PY" -m stateful_rules.adapters.cli lint "${args[@]}" >> "$RUN/probes/lint_$name.log" 2>&1
    code=$?
    echo "{\"lint_s\": $(($(date +%s) - start)), \"exit\": $code}" >> "$RUN/probes/lint_$name.log"
  )
  echo "done lint $name"
done

# probe <mode> <app> [numbers...]
probe() {
  local mode="$1" name="$2"
  shift 2
  [ -d "$APPDIR/$name" ] || return 0
  phase "$RUN/probes/${mode}_$name.log" 900 "$PY" "$HERE/probe.py" "$mode" "$APPDIR/$name" "$@"
  echo "done probe $mode $name"
}
probe split app20_kyc_aml
probe split app27_core_banking
probe record app27_core_banking 100 300 600 1241
probe items app09_order_fulfilment 10 50 100 200 400
probe state app18_saas_billing
probe state app23_customs

# temporal <app> <seconds> [--relaxed]
temporal() {
  local name="$1"
  shift
  [ -d "$APPDIR/$name" ] || return 0
  phase "$RUN/temporal/$name.log" 700 "$PY" "$HERE/temporal_run.py" "$APPDIR/$name" "$@"
  echo "done temporal $name"
}
temporal app18_saas_billing 240
temporal app23_customs 240
temporal app29_national_tax 500 --relaxed

"$PY" "$HERE/summarize.py" "$RUN/results" > "$RUN/summary.md"
ln -sfn "$RUN" "$WORK/latest"
echo "summary: $RUN/summary.md"

# a slow or stalled system is a finding; a script that crashed or an app that lint refuses is a broken test
broken=$(
  grep -l Traceback "$RUN"/results/* "$RUN"/probes/{split,record,items,state}_* "$RUN"/temporal/* 2>/dev/null
  grep -lE '"(lint_graph|standards|type)_problems": [1-9]|"load_problems": \["' "$RUN"/results/*.static 2>/dev/null
)
if [ -n "$broken" ]; then
  echo "BROKEN, look at:" >&2
  echo "$broken" >&2
  exit 1
fi
