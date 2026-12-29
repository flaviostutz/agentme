// Rules that turn the data a provider read about a finding into the facts and tips of its hint
// (agentme-edr-021 rule 14). Nothing is read from free text: a fact is one named field of the data.
import { usageError } from '../shared/errors';
import { HINT_CAPS } from '../shared/skill-commons';
import type { ActionHint } from '../shared/skill-commons';

export type HintRule = {
  // The finding type has material worth fetching later: its hint is `pending` until a fetch.
  attachments?: boolean;
  facts?: { label: string; field: string }[];
  tips?: { text: string; field?: string; contains?: string }[];
};
export type HintRules = { types: Record<string, HintRule> };

// What the provider read about one finding, by `producer:key`.
export type HintRow = {
  // True when the finding has material to fetch; false or absent: nothing to fetch.
  attachments?: boolean;
  fields?: Record<string, string>;
};
export type HintRows = Record<string, HintRow>;

export const parseHintRules = (text: string, path: string): HintRules => {
  const parsed = JSON.parse(text) as Partial<HintRules>;
  if (typeof parsed.types !== 'object' || parsed.types === null)
    throw usageError(`${path}: the hint rules need a "types" object`);
  return { types: parsed.types };
};

export const parseHintRows = (text: string, path: string): HintRows => {
  const parsed = JSON.parse(text) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw usageError(`${path}: the rows must be an object by "producer:key"`);
  return parsed as HintRows;
};

export const oneLine = (text: string): string => text.replaceAll(/\s+/gu, ' ').trim();

export const cutText = (text: string): string =>
  text.length > HINT_CAPS.text ? `${text.slice(0, HINT_CAPS.text - 1)}…` : text;

const present = (value: string): boolean => value !== '' && value !== 'None';

const factsOf = (rule: HintRule, row: HintRow | undefined): string[] =>
  (rule.facts ?? []).flatMap((fact) => {
    const value = oneLine(row?.fields?.[fact.field] ?? '');
    return present(value) ? [cutText(`${fact.label}: ${value}`)] : [];
  });

const tipsOf = (rule: HintRule, row: HintRow | undefined): string[] =>
  (rule.tips ?? []).flatMap((tip) => {
    if (tip.field === undefined) return [cutText(tip.text)];
    const value = (row?.fields?.[tip.field] ?? '').toLowerCase();
    return tip.contains !== undefined && value.includes(tip.contains.toLowerCase())
      ? [cutText(tip.text)]
      : [];
  });

// The hint of a finding before anything is fetched; undefined when the rules say nothing about it.
// A finding of a sensitive type gets a `skipped` hint without any text.
export const initialHint = (
  finding: { ref: string; title: string },
  rule: HintRule | undefined,
  row: HintRow | undefined,
  sensitive: boolean,
): ActionHint | undefined => {
  if (sensitive)
    return {
      key: finding.ref,
      title: finding.title,
      status: 'skipped',
      reason: 'sensitive finding type',
    };
  if (rule === undefined) return undefined;
  const facts = factsOf(rule, row).slice(0, HINT_CAPS.facts);
  const tips = tipsOf(rule, row).slice(0, HINT_CAPS.tips);
  const pending = rule.attachments === true && row?.attachments === true;
  if (!pending && facts.length === 0 && tips.length === 0) return undefined;
  return {
    key: finding.ref,
    title: finding.title,
    status: pending ? 'pending' : 'fetched',
    ...(facts.length > 0 ? { facts } : {}),
    ...(tips.length > 0 ? { tips } : {}),
  };
};
