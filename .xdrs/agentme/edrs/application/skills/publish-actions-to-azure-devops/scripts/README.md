# publish-actions-to-azure-devops scripts

CLI scripts of the skill, built on `skill-commons` (see `../SKILL.md` for the flow, the routing
config schema and the confirmation rules).

```sh
npx -y tsx@4.23.15 src/adapters/cli/plan.ts --actions actions.json --out-dir <run> --config routing.json
npx -y tsx@4.23.15 src/adapters/cli/record.ts --plan <run>/.work/plan.json --results <upsert-output.json> --out-dir <run>
npx -y tsx@4.23.15 src/adapters/cli/resync.ts --plan <run>/.work/plan.json --work-items <list.json> --out-dir <run>
```

Run any script with `--help` for its flags. Exit 2 is a usage error or an invalid config or
standard file; `record` exits 1 when an action failed.

## Tests

`make lint test` runs `tsc`, `eslint`, the jest suite (golden end-to-end test in
`src/app/e2e.test.ts`: plan, mocked upsert results, record, re-plan no-op) and a smoke test of the
CLI. Regenerate the golden files in `fixtures/golden` with `UPDATE_GOLDEN=1 pnpm exec jest` after an
intended change and review the diff.
