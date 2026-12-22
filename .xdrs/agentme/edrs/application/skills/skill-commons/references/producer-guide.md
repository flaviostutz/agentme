# Producer guide: findings.json

How a skill writes `findings.json` so that `propose-actions` and the publish skills can use it. The rules are in [agentme-edr-policy-021](../../../../principles/021-findings-and-actions-standard.md); the code is in `scripts/src/index.ts`, imported through the `scripts/src/shared/skill-commons.ts` of the producer ([wiring steps](../SKILL.md)).

## Steps

1. Map each finding of the producer to a record with a stable `key` (the same finding gets the same key in every run) and a `title`.
2. Fill the vocabulary attributes that apply: `severity`, `status`, `target_date`, `resource`, `description`, `support_group`, `type`, `url`. Leave a missing value out; do not invent it. Set `severity` and `target_date` only; `urgency` and the severity of an action are computed by `propose-actions`, never by the producer.
3. Put text that must never leave the machine (notes, attachment paths) in `details`, which is sensitive by default.
4. Build the file with `buildStandardFile({ kind: 'findings', generator, records, scope, warnings })`. Vocabulary attributes get their `field_meta` automatically. For an attribute of the producer, pass `fieldMeta: { name: { meaning, sensitive } }` with a meaning under 20 words.
5. Write it with `writeStandardFile(<run-folder>/findings.json, file)`, which validates before writing.
6. Render your findings as `chat.md` with your own code (escape text with `escapeMarkdown`) and list `file.warnings` in the chat.

## Minimal example

```ts
import { buildStandardFile, writeStandardFile } from './shared/skill-commons';

await writeStandardFile(
  '.tmp/my-producer/2026-05-01-1000/findings.json',
  buildStandardFile({
    kind: 'findings',
    generator: 'my-producer',
    scope: { source: 'weekly scan' },
    records: [
      { key: 'F-1', title: 'Certificate expires', severity: 'high', target_date: '2026-05-10' },
    ],
  }),
);
```

## Checks

- `npx -y tsx@4.23.15 <skill-commons>/scripts/src/adapters/cli/validate-standard-file.ts <file> --kind findings` exits 0, or 2 naming the file, the record key and the attribute path.
- Valid and invalid examples live in `scripts/fixtures/`.

## Do not

- Do not put a person's name, e-mail or assignee in any attribute: the library never publishes `clues`, `notes`, `assigned`, `person` and similar names, but a value pasted into a free text attribute cannot be detected.
- Do not reuse a vocabulary name with another meaning.
- Do not add organisation-specific values to the producer code: read them from its optional `--config` file (rule 12).
