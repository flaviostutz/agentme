#!/bin/bash
# The ladders of sessions on a Temporal test server: one dimension at a time, until a step is cut off.
# usage: run_ladder.sh <work folder>
#   LIMIT=60   seconds one step may take; the bigger steps of its ladder are then skipped
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
RULES="$ROOT/regosaga/tests_stress_huge"
PY="$ROOT/.venv/bin/python"
export PYTHONPATH="${LIB_SRC:-$ROOT/regosaga/src:$ROOT/temposaga/src}" PYTHONDONTWRITEBYTECODE=1
source "$RULES/cap.sh"
new_ladder_run "$1"

ladder "$HERE/ladder_sessions.py" events 10 100 300 1000 3000 10000
ladder "$HERE/ladder_sessions.py" sessions 1 10 100 300 1000 3000
ladder "$HERE/ladder_sessions.py" data 10000 400000 4000000 16000000 64000000
ladder "$HERE/ladder_sessions.py" input 10000 100000 300000 500000 1000000
ladder "$HERE/ladder_sessions.py" reply 10000 100000 500000 1000000 1900000 3000000

end_ladder_run "$RULES"
