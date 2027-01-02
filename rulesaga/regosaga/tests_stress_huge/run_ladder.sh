#!/bin/bash
# The ladders of the rules alone: one dimension at a time, until a step is cut off.
# usage: run_ladder.sh <work folder>
#   LIMIT=60   seconds one step may take; the bigger steps of its ladder are then skipped
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
PY="$ROOT/.venv/bin/python"
export PYTHONPATH="${LIB_SRC:-$ROOT/regosaga/src}" PYTHONDONTWRITEBYTECODE=1
source "$HERE/cap.sh"
new_ladder_run "$1"

ladder "$HERE/ladder.py" items 10 100 300 1000 3000 10000 30000 60000 100000
ladder "$HERE/ladder.py" rules 50 200 800 3200 6400 12800 24000 48000 96000
ladder "$HERE/ladder.py" join 100 300 500 700 1000 3000
ladder "$HERE/ladder.py" group 100 300 1000 2000 3000 10000
ladder "$HERE/ladder.py" data 100 1000 10000 20000 40000 100000 200000 2000000
ladder "$HERE/ladder.py" payload 100000 1000000 4000000 16000000 64000000

end_ladder_run "$HERE"
