# Phase 5: Build and present

Goal: write the final files with the script, print `chat.md` unchanged and offer to detail more.

## Build

```
npx -y tsx@4.23.15 src/adapters/cli/build.ts --out-dir <run-dir> [--previous <actions.json|run-dir>] [--placeholders] [--max-rows <n>] [--mode full|delta] [--group <name,...>]
```

1. Pass `--placeholders` so findings with no detailed action are listed as "not detailed" actions. Without it, uncovered findings exit 2 with a hint.
2. Pass `--previous` when the user confirmed the `previous-candidate:` of phase 1 (or gave a path). The script compares by finding and writes `change` and `changelog` on each action: new, changed, unchanged. A rebuild in the same run passes the same `--previous` again. A path that does not exist exits 2; an unreadable file only gives a warning and no changelog.
3. The script computes `severity` (the highest of the findings), `urgency`, `target` (the earliest target date), `sensitive` and the order of the actions, writes `actions.json`, `chat.md` and `actions.md`, and prints the chat followed by `results-path: <run-dir>/`.
4. `--mode delta` shows only the new and changed actions (the `#` numbers stay the same as in the full plan) plus the "No longer pending" list; it exits 2 when there is no comparable previous plan. `--group` shows only the named groups. `--compare` and `--max-actions` are aliases of `--previous` and `--max-rows`.
5. `chat.md` shows at most `max_rows` actions (default 30) and stays under 3000 words. When actions are cut, a "Not shown" section above the closing links counts them per colour and group and points to `actions.md`.

## Screens

- `chat.md`: links line, `# Plan of actions`, generated line, "Compared with", the disclaimer, `> Warning:` lines, `## Executive summary`, the `## Summary` table (group, actions, now/then/later, 🔴 🟡 🔵), then per group a heading with its counts and a table `# | Status | Action | Details | Est. | Target date | Findings`. Status is the colour icon, Action is the title linked to its heading in `actions.md` (no link when `[NEEDS REFINING]`), Findings are links such as `[🔴1](url)` numbered by their position in the closing list of the action (at most 5, then `+N`).
- `actions.md`: the same header and tables with anchors, then per action: heading `### 🔴 1 - title`, bullets (target date with the policy link, estimate, depends on, findings closed, change since the previous run), executive summary, description, affected elements, how-to guides, how to test, Analysis, Related Findings and the last 3 changelog entries, and at the end the "Template limits" table.
- Order: groups in the order of their findings; in a group the actions with most 🔴 first (counting what they unblock in other groups), then 🟡, then 🔵; every action after the ones it depends on.

## Present

The presentation contract of the SKILL applies: the answer starts with `chat.md`, and `build` prints `PRESENT NOW` on stderr as a reminder. The findings screen of a producer is never shown together with the plan.

1. Print the content of `chat.md` unchanged. It already has the links to `chat.md`, `actions.md` and `actions.json` at the top and the bottom, plus the plan summary and the warnings. Do not regenerate or summarize it.
2. End the message with `results-path: <run-dir>/` as the last line.
3. If the user asked something specific, answer after the screen.
4. Say that the plan is a proposal and that `actions.md` has the description, analysis and related findings of every action.
5. When some actions are `[NEEDS REFINING]`, end with one question of at most 40 words: detail the next 3, 5 or 10, all the rest, a criterion written by the user, or stop here; recommend the next 3. Skip it when every action is detailed.
6. Self-check before sending: the answer has the `# Plan of actions` heading, the table of every group and, when `chat.md` has it, the "Not shown" section. Otherwise paste `chat.md` at the top.
7. In silent mode (explicitly requested in this activation) print only the links and the `results-path:` line.

## Refine: detail more actions later

When `chat.md` says that actions are only listed, or the user asks to detail some:

```
npx -y tsx@4.23.15 src/adapters/cli/refine.ts --out-dir <run-dir> (--rows 3,4 | --keys <key>,<key> | --next 3)
```

- `--rows` takes the positions (`#`) of `chat.md`, `--keys` the action keys, `--next N` the first N placeholders. Only placeholders can be selected; a detailed action is refused ("already detailed").
- For each selection it writes `.work/refine/<key>.context.json` (its findings and cluster) and `.work/refine/<key>.action.json` (an empty skeleton).
- Ground the selection as in [phase-2-ground.md](phase-2-ground.md), fill each skeleton as in [phase-3-analyse.md](phase-3-analyse.md), send it with `upsert-action --file`, run `check`, then run `build` again with the same flags and print the new `chat.md`.
- Continue in the same run folder; never run `candidates` again for it. Keep the actions already detailed unchanged, unless the new research shows that clusters must merge or split; say so.
- Repeat the closing question until every action is detailed or the user stops.
- "nothing to refine" (exit 0) means that every finding is already detailed.

## Done when

`actions.json`, `chat.md` and `actions.md` exist, `chat.md` was printed unchanged and the `results-path:` line is last.
