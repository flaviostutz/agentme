# Sourced by the run scripts of the huge stress tests.
# A test may take LIMIT seconds. One that is cut off means that the bigger ones of its kind are skipped.
LIMIT="${LIMIT:-60}"
# one system for each limit the 30 generated ones showed; APPS=all runs all of them
MAIN_SYSTEMS="cafe_loyalty order_fulfilment saas_billing customs core_banking megacorp_erp"
APPS="${APPS:-$MAIN_SYSTEMS}"
[ "$APPS" = all ] && APPS=""
declare -A CUT=() # kind of test -> the first one that was cut off

# capped <kind> <label> <output file> <seconds of grace> <command...>
# Appends the output of the command to the file, then {"cut": LIMIT}; or only {"skipped": why}.
capped() {
  local kind="$1" label="$2" out="$3" grace="$4" code=0 start=$SECONDS
  shift 4
  if [ -n "${CUT[$kind]:-}" ]; then
    echo "{\"skipped\": \"${CUT[$kind]} took over ${LIMIT}s\"}" >> "$out"
    echo "skipped: $kind of $label"
    return
  fi
  timeout -k 10 $((LIMIT + grace)) "$@" >> "$out" 2>&1 < /dev/null || code=$?
  # a test that took long and still finished is a result, not a cut
  if stopped "$out" "$code" $((SECONDS - start)) "$grace"; then
    CUT[$kind]="$label"
    echo "{\"cut\": $LIMIT}" >> "$out"
    echo "cut off after ${LIMIT}s: $kind of $label"
  elif ((code != 0)); then
    echo "{\"exit\": $code}" >> "$out"
  fi
}

# stopped <output file> <exit code> <seconds taken> <seconds of grace>
# Was it killed at the limit, or did a session stop watching at the limit without having completed?
stopped() {
  local total
  if (($2 == 124 || $2 == 137)) && (($3 >= LIMIT + $4 - 1)); then
    return 0
  fi
  total=$(sed -n 's/.*"final": true.*"total_s": \([0-9]*\).*/\1/p' "$1")
  [ -n "$total" ] && ((total >= LIMIT)) && ! grep -q '"final": true.*"completed": true' "$1"
}

# was the test of this output file cut off or skipped?
unfinished() {
  grep -qE '^\{"(cut|skipped)"' "$1"
}

# the generated applications of a folder, smallest rules first
by_size() {
  local app
  for app in "$1"/*; do
    echo "$(find "$app" -name '*.rego' -exec cat {} + | wc -c) $app"
  done | sort -n | cut -d' ' -f2-
}

# new_ladder_run <work folder>: sets RUN
new_ladder_run() {
  mkdir -p "$1"
  WORK="$(cd "$1" && pwd)"
  RUN="$WORK/runs/$(date +%Y%m%d-%H%M%S)-ladder"
  mkdir -p "$RUN/ladders"
  git -C "$HERE" rev-parse --short HEAD > "$RUN/commit.txt"
  echo "results in $RUN"
}

# ladder <script> <name> <size>...
ladder() {
  local script="$1" name="$2" size
  shift 2
  for size in "$@"; do
    capped "$name" "$name $size" "$RUN/ladders/$name-$(printf %09d "$size").log" 0 "$PY" "$script" "$name" "$size"
    echo "done $name $size $(date +%T)"
  done
}

# end_ladder_run <folder of summarize_ladder.py>
end_ladder_run() {
  "$PY" "$1/summarize_ladder.py" "$RUN/ladders" > "$RUN/ladders.md"
  ln -sfn "$RUN" "$WORK/latest-ladder"
  echo "summary: $RUN/ladders.md"
  local broken="" log
  for log in "$RUN"/ladders/*.log; do
    # a process that was killed at the limit may leave a traceback behind: that is no failure
    unfinished "$log" || ! grep -q Traceback "$log" || broken+="$log"$'\n'
  done
  if [ -n "$broken" ]; then
    echo "look at:" >&2
    echo "$broken" >&2
    exit 1
  fi
}
