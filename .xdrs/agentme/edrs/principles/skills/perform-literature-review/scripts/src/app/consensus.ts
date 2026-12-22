import { usageError } from '../shared/errors';

import { parseArgs, printHelpIfRequested, requireString } from './args';
import { dataFile, readJsonFile, requireRun, writeJsonFile } from './model';
import type { Deps } from './ports';
import type { ScoreReport, Scored } from './scoring';
import { asArray, asEnum, asObject, asSourceId, asString } from './validate';

const USAGE = 'consensus --run <node-dir> [--now-year <yyyy>]';

// Consensus version 1. Changing any threshold requires a new version (references/consensus.md).
export const CONSENSUS_VERSION = 1;
export const ESTABLISHED_SHARE = 0.75;
export const ESTABLISHED_MIN_SUPPORTERS = 5;
export const CONTESTED_SHARE = 0.3;
export const CONTESTED_MIN_CHALLENGERS = 2;
export const EMERGING_MIN_SUPPORTERS = 2;
export const EMERGING_RECENT_SHARE = 0.6;
export const RECENT_YEARS = 5;
export const MAX_ITEMS = 12;
export const MIN_ITEMS = 4;

export const CATEGORIES = ['concept', 'problem', 'solution', 'debate'] as const;
export const STANCES = ['supports', 'challenges', 'neutral'] as const;
export type Label = 'established' | 'emerging' | 'contested' | 'marginal';

export type Item = { id: string; name: string; category: (typeof CATEGORIES)[number] };
export type Stance = { source: string; item: string; stance: (typeof STANCES)[number] };
export type StanceFile = { items: Item[]; stances: Stance[] };

export const parseStances = (value: unknown): StanceFile => {
  const root = asObject(value, 'stances.json');
  const items = asArray(root['items'], 'stances.json.items').map((raw, index) => {
    const where = `stances.json.items[${index}]`;
    const item = asObject(raw, where);
    const id = asString(item['id'], `${where}.id`);
    if (!/^C\d+$/u.test(id)) throw usageError(`${where}.id must look like C3`);
    return {
      id,
      name: asString(item['name'], `${where}.name`),
      category: asEnum(item['category'], CATEGORIES, `${where}.category`),
    };
  });
  if (items.length > MAX_ITEMS) {
    throw usageError(
      `stances.json has ${items.length} items; keep at most ${MAX_ITEMS} and propose child reviews for the rest`,
    );
  }
  const ids = new Set(items.map((item) => item.id));
  if (ids.size !== items.length) throw usageError('stances.json.items has duplicate ids');
  const stances = asArray(root['stances'], 'stances.json.stances').map((raw, index) => {
    const where = `stances.json.stances[${index}]`;
    const stance = asObject(raw, where);
    const item = asString(stance['item'], `${where}.item`);
    if (!ids.has(item)) throw usageError(`${where}.item ${item} is not in items`);
    return {
      source: asSourceId(stance['source'], `${where}.source`),
      item,
      stance: asEnum(stance['stance'], STANCES, `${where}.stance`),
    };
  });
  return { items, stances };
};

export type ItemConsensus = {
  item: string;
  name: string;
  category: Item['category'];
  supporters: number;
  supportWeight: number;
  challengers: number;
  challengeWeight: number;
  supportShare: number | null;
  synthesisSupports: boolean;
  recentShare: number | null;
  label: Label;
};

const round2 = (value: number): number => Math.round(value * 100) / 100;
const isSynthesis = (source: Scored): boolean =>
  source.design === 'synthesis' || source.design === 'consensus';

export const labelFor = (row: Omit<ItemConsensus, 'label'>): Label => {
  const total = row.supportWeight + row.challengeWeight;
  const challengeShare = total === 0 ? 0 : row.challengeWeight / total;
  if (challengeShare >= CONTESTED_SHARE && row.challengers >= CONTESTED_MIN_CHALLENGERS)
    return 'contested';
  const supportShare = row.supportShare ?? 0;
  if (
    supportShare >= ESTABLISHED_SHARE &&
    (row.synthesisSupports || row.supporters >= ESTABLISHED_MIN_SUPPORTERS)
  ) {
    return 'established';
  }
  if (row.supporters >= EMERGING_MIN_SUPPORTERS && (row.recentShare ?? 0) >= EMERGING_RECENT_SHARE)
    return 'emerging';
  return 'marginal';
};

export const consensusFor = (
  item: Item,
  stances: readonly Stance[],
  sources: ReadonlyMap<string, Scored>,
  nowYear: number,
): ItemConsensus => {
  let supporters = 0;
  let challengers = 0;
  let supportWeight = 0;
  let challengeWeight = 0;
  let recentWeight = 0;
  let synthesisSupports = false;
  const seen = new Set<string>();
  for (const stance of stances) {
    const source = sources.get(stance.source);
    if (stance.item !== item.id || source === undefined || seen.has(source.id)) continue;
    seen.add(source.id);
    if (stance.stance === 'supports') {
      supporters += 1;
      supportWeight += source.score;
      if (source.year !== null && source.year > nowYear - RECENT_YEARS)
        recentWeight += source.score;
      synthesisSupports ||= isSynthesis(source);
    } else if (stance.stance === 'challenges') {
      challengers += 1;
      challengeWeight += source.score;
    }
  }
  const total = supportWeight + challengeWeight;
  const row = {
    item: item.id,
    name: item.name,
    category: item.category,
    supporters,
    supportWeight: round2(supportWeight),
    challengers,
    challengeWeight: round2(challengeWeight),
    supportShare: total === 0 ? null : round2(supportWeight / total),
    synthesisSupports,
    recentShare: supportWeight === 0 ? null : round2(recentWeight / supportWeight),
  };
  return {
    ...row,
    label: labelFor({
      ...row,
      supportShare: total === 0 ? null : supportWeight / total,
      recentShare: supportWeight === 0 ? null : recentWeight / supportWeight,
    }),
  };
};

const share = (value: number | null): string => (value === null ? 'n/a' : value.toFixed(2));

export const consensusTable = (rows: readonly ItemConsensus[]): string => {
  const lines = [
    '| Item | Category | Supporters (S) | Challengers (C) | S share | Synthesis? | Recent share | Label |',
    '|---|---|---|---|---|---|---|---|',
  ];
  for (const row of rows) {
    lines.push(
      `| ${row.item} ${row.name} | ${row.category} | ${row.supporters} (${row.supportWeight}) | ${row.challengers} (${row.challengeWeight}) | ${share(row.supportShare)} | ${row.synthesisSupports ? 'yes' : 'no'} | ${share(row.recentShare)} | ${row.label} |`,
    );
  }
  return `${lines.join('\n')}\n`;
};

export const runConsensus = (argv: readonly string[], deps: Deps): number => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'consensus --run .tmp/perform-literature-review/my-topic/root --now-year 2026',
    )
  ) {
    return 0;
  }
  const parsed = parseArgs(argv);
  const run = requireRun(deps.files, requireString(parsed, 'run', USAGE));
  const scoresFile = dataFile(run, 'scores');
  if (!deps.files.exists(scoresFile)) throw usageError('run the score command first');
  const report = readJsonFile(deps.files, scoresFile, undefined) as ScoreReport;
  const nowYear =
    typeof parsed['now-year'] === 'string' ? Number(parsed['now-year']) : report.nowYear;
  if (!Number.isInteger(nowYear)) throw usageError('--now-year must be a year');
  const file = parseStances(readJsonFile(deps.files, dataFile(run, 'stances'), undefined));
  const sources = new Map(report.sources.map((source) => [source.id, source]));
  const unknown = file.stances
    .filter((stance) => !sources.has(stance.source))
    .map((stance) => stance.source);
  const rows = file.items.map((item) => consensusFor(item, file.stances, sources, nowYear));
  writeJsonFile(deps.files, dataFile(run, 'consensus'), {
    consensusVersion: CONSENSUS_VERSION,
    scoringVersion: report.scoringVersion,
    nowYear,
    items: rows,
    ignoredSources: [...new Set(unknown)],
  });
  if (file.items.length < MIN_ITEMS)
    deps.output.err(
      `warning: only ${file.items.length} items; aim for ${MIN_ITEMS}-${MAX_ITEMS}\n`,
    );
  if (unknown.length > 0)
    deps.output.err(
      `warning: stances for sources not in scores were ignored: ${[...new Set(unknown)].join(', ')}\n`,
    );
  deps.output.out(consensusTable(rows));
  return 0;
};
