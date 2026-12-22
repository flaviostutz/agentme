// Builds a standard file with the `field_meta` that the vocabulary supplies, so a producer only
// explains the attributes of its own (agentme-edr-policy-021 rules 03 and 04).
import type { FieldMeta, FileKind, StandardFile, StandardRecord } from '../shared/standard-types';
import { FIXED_ATTRIBUTES, SCHEMA_VERSION, VOCABULARY } from '../shared/standard-vocabulary';

export type BuildInput<R extends StandardRecord> = {
  kind: FileKind;
  generator: string;
  records: R[];
  generatedAt?: string;
  scope?: Record<string, unknown>;
  // Defaults to key and title.
  required?: string[];
  warnings?: string[];
  // Entries for attributes outside the vocabulary and nested paths; they win over the vocabulary.
  fieldMeta?: Record<string, FieldMeta>;
};

export const buildFieldMeta = (
  kind: FileKind,
  records: readonly StandardRecord[],
  extra: Record<string, FieldMeta> = {},
): Record<string, FieldMeta> => {
  const names = [
    ...new Set(
      records.flatMap((record) =>
        Object.keys(record).filter((name) => !FIXED_ATTRIBUTES.includes(name)),
      ),
    ),
  ];
  const fromVocabulary = Object.fromEntries(
    names.map((name) => {
      const known = extra[name] ?? VOCABULARY[kind][name];
      if (known === undefined) {
        throw new Error(
          `attribute ${name} is not in the ${kind} vocabulary: pass its meaning and sensitive in fieldMeta`,
        );
      }
      return [name, { meaning: known.meaning, sensitive: known.sensitive }];
    }),
  );
  return { ...extra, ...fromVocabulary };
};

export const buildStandardFile = <R extends StandardRecord>(
  input: BuildInput<R>,
): StandardFile<R> => ({
  schema_version: SCHEMA_VERSION,
  kind: input.kind,
  generator: input.generator,
  generated_at: input.generatedAt ?? new Date().toISOString(),
  scope: input.scope ?? {},
  required: input.required ?? ['key', 'title'],
  warnings: input.warnings ?? [],
  field_meta: buildFieldMeta(input.kind, input.records, input.fieldMeta),
  records: input.records,
});
