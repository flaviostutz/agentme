#!/bin/bash
# Correctness at scale: every ladder and system checked for rules that were not processed or were processed wrongly.
# usage: run_verify.sh <work folder>
#   APPS="cafe_loyalty saas_billing"  only these systems; APPS=all for all 30, default one per kind of limit
#   ENGINE=regorus                    the engine under test
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
PY="$ROOT/.venv/bin/python"
export PYTHONPATH="${LIB_SRC:-$ROOT/regosaga/src}:$HERE" PYTHONDONTWRITEBYTECODE=1
export ENGINE="${ENGINE:-regorus}"
source "$HERE/cap.sh"
OPA="$(cd "$ROOT" && mise which opa)" || exit 1
export PATH="$(dirname "$OPA"):$PATH"
mkdir -p "$1"
APPDIR="$(cd "$1" && pwd)/verify-apps"

failed=0
"$PY" "$HERE/verify.py" ladders || failed=1
rm -rf "$APPDIR"
"$PY" "$HERE/generate.py" "$APPDIR" ${APPS:-} > /dev/null || exit 1
"$PY" "$HERE/verify.py" systems "$APPDIR" || failed=1
exit $failed
