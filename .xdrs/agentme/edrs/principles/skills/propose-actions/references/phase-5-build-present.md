# Phase 5: Build and present

Goal: write the final files with the script, print `chat.md` unchanged and offer to detail more.

## Build

```
npx -y tsx@4.23.15 src/adapters/cli/build.ts --out-dir <run-dir> [--previous <actions.json|run-dir>] [--placeholders] [--max-rows <n>]
```

1. Pass `--placeholders` so findings with no detailed action are listed as "not detailed" actions. Without it, uncovered findings exit 2 with a hint.
2. Pass `--previous` when the user confirmed the `previous-candidate:` of phase 1 (or gave a path). The script compares by finding and writes `change` and `changelog` on each action: new, changed, unchanged. A rebuild in the same run passes the same `--previous` again. A path that does not exist exits 2; an unreadable file only gives a warning and no changelog.
3. The script computes `severity` (the highest of the findings), `urgency`, `target` (the earliest target date), `sensitive` and the order of the actions, writes `actions.json`, `chat.md` and `actions.md`, and prints the chat followed by `results-path: <run-dir>/`.
4. `chat.md` shows at most `max_rows` actions (default 30), then a line "N more in actions.md"; it keeps the highest priority first and stays under 3000 words.

## Present

1. Print the content of `chat.md` unchanged. It already has the links to `chat.md`, `actions.md` and `actions.json` at the top and the bottom, plus the plan summary and the warnings. Do not regenerate or summarize it.
2. End the message with `results-path: <run-dir>/` as the last line.
3. If the user asked something specific, answer after the screen.
4. In silent mode (explicitly requested in this activation) print only the links and the `results-path:` line.

## Refine: detail more actions later

When `chat.md` says that actions are only listed, or the user asks to detail some:

```
npx -y tsx@4.23.15 src/adapters/cli/refine.ts --out-dir <run-dir> (--rows 3,4 | --keys <key>,<key> | --next 3)
```

- `--rows` takes the positions (`#`) of `chat.md`, `--keys` the action keys, `--next N` the first N placeholders. Only placeholders can be selected; a detailed action is refused ("already detailed").
- For each selection it writes `.work/refine/<key>.context.json` (its findings and cluster) and `.work/refine/<key>.action.json` (an empty skeleton).
- Ground the selection as in [phase-2-ground.md](phase-2-ground.md), fill each skeleton as in [phase-3-analyse.md](phase-3-analyse.md), send it with `upsert-action --file`, run `check`, then run `build` again with the same flags and print the new `chat.md`.
- "nothing to refine" (exit 0) means that every finding is already detailed.

## Done when

`actions.json`, `chat.md` and `actions.md` exist, `chat.md` was printed unchanged and the `results-path:` line is last.
