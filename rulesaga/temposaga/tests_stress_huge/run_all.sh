#!/bin/bash
# Generates the 30 systems as session applications, dry runs them one at a time, then runs the probes.
# usage: run_all.sh <work folder>
#   APPS="cafe_loyalty saas_billing"  only these systems; APPS=all for all 30, default one per kind of limit (probes of the others are skipped)
#   LIB_SRC=<folders>                 the libraries under test, default the two src folders of the workspace
#   LIMIT=60                          seconds one test may take; bigger ones of its kind are then skipped
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$1"
WORK="$(cd "$1" && pwd)"
RUN="$WORK/runs/$(date +%Y%m%d-%H%M%S)"
APPDIR="$WORK/apps"
ROOT="$(cd "$HERE/../.." && pwd)"
RULES="$ROOT/regosaga/tests_stress_huge"  # the generator and the measuring of the rules alone
PY="$ROOT/.venv/bin/python"
export PYTHONPATH="${LIB_SRC:-$ROOT/regosaga/src:$ROOT/temposaga/src}:$HERE:$RULES"
export PYTHONDONTWRITEBYTECODE=1
source "$RULES/cap.sh"
OPA="$(cd "$ROOT" && mise which opa)" || exit 1
export PATH="$(dirname "$OPA"):$PATH"

mkdir -p "$RUN/results" "$RUN/probes"
git -C "$HERE" rev-parse --short HEAD > "$RUN/commit.txt"
git -C "$HERE" status --short -- "$ROOT/regosaga/src" "$ROOT/temposaga/src" >> "$RUN/commit.txt"
rm -rf "$APPDIR"
"$PY" "$HERE/generate_sessions.py" "$APPDIR" ${APPS:-} > /dev/null || exit 1
echo "results in $RUN"

# dry <kind> <app folder> <mode> [options...]
dry() {
  local kind="$1" app="$2" name
  name=$(basename "$app")
  shift 2
  capped "$kind" "$name" "$RUN/results/$name.$kind" 0 "$PY" "$HERE/run_sessions.py" "$app" dry "$@"
}

while read -r app; do
  name=$(basename "$app")
  out="$RUN/results/$name"
  capped static "$name" "$out.static" 0 "$PY" "$HERE/run_sessions.py" "$app" static
  dry happy "$app" happy
  if grep -q '"completed": true' "$out.happy"; then
    dry faults "$app" faults
    dry reject "$app" reject
  elif ! unfinished "$out.happy"; then
    # what would happen with the limits raised
    dry relaxed "$app" happy --relaxed
  fi
  echo "done $name $(date +%T)"
done < <(by_size "$APPDIR")

# how long the real lint and scenarios commands take
for name in app04_hotel_booking app09_order_fulfilment app14_real_estate; do
  [ -d "$APPDIR/$name" ] || continue
  log="$RUN/probes/lint_$name.log"
  args=(--catalog "$name.models:MODELS" --rules "$name")
  connectors=(--connectors "$name.connectors:CONNECTORS")
  pushd "$APPDIR/$name" > /dev/null || exit
  "$PY" -m temposaga.adapters.cli build "${args[@]}" "${connectors[@]}" > "$log" 2>&1
  for command in lint scenarios; do
    extra=()
    [ "$command" = lint ] && extra=("${connectors[@]}")
    start=$SECONDS
    capped "$command" "$name" "$log" 0 "$PY" -m temposaga.adapters.cli "$command" "${args[@]}" "${extra[@]}"
    echo "{\"${command}_s\": $((SECONDS - start))}" >> "$log"
  done
  popd > /dev/null || exit
  echo "done lint $name"
done

# probe <mode> <app> [numbers...]
probe() {
  local mode="$1" name="$2"
  shift 2
  [ -d "$APPDIR/$name" ] || return 0
  capped "$mode" "$name $*" "$RUN/probes/${mode}_$name.log" 0 "$PY" "$HERE/probe_sessions.py" "$mode" "$APPDIR/$name" "$@"
  echo "done probe $mode $name $*"
}
for count in 100 300 600 1241; do probe record app27_core_banking "$count"; done
for count in 10 50 100 200 400; do probe items app09_order_fulfilment "$count"; done
probe state app18_saas_billing
probe state app23_customs

"$PY" "$HERE/summarize.py" "$RUN/results" > "$RUN/summary.md"
ln -sfn "$RUN" "$WORK/latest"
echo "summary: $RUN/summary.md"

# a slow or stalled system is a finding; a script that crashed or an app that lint refuses is a broken test
broken=$(
  grep -l Traceback "$RUN"/results/* "$RUN"/probes/{record,items,state}_* 2>/dev/null
  grep -lE '"session_problems": [1-9]' "$RUN"/results/*.static 2>/dev/null
)
if [ -n "$broken" ]; then
  echo "BROKEN, look at:" >&2
  echo "$broken" >&2
  exit 1
fi
