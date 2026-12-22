import { usageError } from '../shared/errors';

import { parseArgs, printHelpIfRequested, requireString } from './args';
import type { Deps } from './ports';
import { asEnum } from './validate';

const USAGE = 'review-ratio-check --preset quick|standard|deep (--file <review.md> | --budgets)';

export const PRESETS = ['quick', 'standard', 'deep'] as const;
type Preset = (typeof PRESETS)[number];
export const WORD_CAPS = { quick: 2500, standard: 4000, deep: 5000 } as const;
// Same proportion and tolerance as the write-research skill (_core-adr-policy-006).
export const RATIO_TARGETS = { Introduction: 3, Methods: 5, Results: 6, Discussion: 4 } as const;
export const RATIO_TOLERANCE = 0.25;
// Hard per-section caps from _core-adr-policy-006 (words, excluding tables).
export const SECTION_CAPS = {
  Abstract: 200,
  Introduction: 700,
  Methods: 1200,
  Results: 1800,
  Discussion: 1000,
  Conclusion: 400,
} as const;
// Abstract and Conclusion are reserved first; the rest of the cap is the IMRAD body.
const FRAME_BUDGETS = {
  quick: { Abstract: 150, Conclusion: 250 },
  standard: { Abstract: 180, Conclusion: 350 },
  deep: { Abstract: 180, Conclusion: 380 },
} as const;

type Section = keyof typeof SECTION_CAPS;
const BODY = Object.keys(RATIO_TARGETS) as (keyof typeof RATIO_TARGETS)[];
const WEIGHT_TOTAL = BODY.reduce((total, name) => total + RATIO_TARGETS[name], 0);

// Word budget per section: the ratio share of the body, kept 5% under the policy cap.
export const sectionBudgets = (preset: Preset): Record<Section, number> => {
  const frame = FRAME_BUDGETS[preset];
  const body = WORD_CAPS[preset] - frame.Abstract - frame.Conclusion;
  const budgets = { ...frame } as Record<Section, number>;
  for (const name of BODY) {
    const share = Math.floor((body * RATIO_TARGETS[name]) / WEIGHT_TOTAL);
    budgets[name] = Math.min(share, Math.floor(SECTION_CAPS[name] * 0.95));
  }
  return budgets;
};

export const splitSections = (text: string): Map<string, string[]> => {
  const sections = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) {
      current = [];
      sections.set(line.slice(3).trim(), current);
    } else if (!line.startsWith('# ') && current !== undefined) {
      current.push(line);
    }
  }
  return sections;
};

// Mirrors the write-research word counter: Markdown syntax stripped, tables counted as prose.
export const countWords = (markdown: string): number => {
  let cleaned = markdown;
  cleaned = cleaned.replaceAll(/^\|(?:\s*[-:]+\s*\|)+\s*$/gmu, ' ');
  cleaned = cleaned.replaceAll(/```[\s\S]*?```/gu, ' ');
  cleaned = cleaned.replaceAll(/`([^`]*)`/gu, '$1');
  cleaned = cleaned.replaceAll(/!\[([^\]]*)\]\([^)]*\)/gu, '$1');
  cleaned = cleaned.replaceAll(/\[([^\]]+)\]\([^)]*\)/gu, '$1');
  cleaned = cleaned.replaceAll(/^#+\s+/gmu, '');
  cleaned = cleaned.replaceAll(/[|*_>#-]/gu, ' ');
  cleaned = cleaned.replaceAll(/[^\p{L}\p{N}_'’]+/gu, ' ');
  const words = cleaned.trim().split(/\s+/u).filter(Boolean);
  return words.length;
};

const withoutTables = (lines: readonly string[]): string =>
  lines.filter((line) => !line.trim().startsWith('|')).join('\n');

export type RatioRow = {
  section: string;
  actual: number;
  target: number;
  delta: number;
  ok: boolean;
};

export type SectionRow = {
  section: string;
  words: number;
  budget: number;
  cap: number;
  ok: boolean;
};

export type RatioReport = {
  counts: Record<string, number>;
  prose: Record<string, number>;
  proseWords: number;
  cap: number;
  capOk: boolean;
  sections: SectionRow[];
  ratio: RatioRow[];
  ok: boolean;
};

// Tables are script output pasted verbatim (PRISMA, scores, consensus), so they are left out
// of caps and ratios; otherwise Results would always look oversized.
export const ratioReport = (text: string, preset: Preset): RatioReport => {
  const parsed = splitSections(text);
  const counts: Record<string, number> = {};
  const prose: Record<string, number> = {};
  let proseWords = 0;
  for (const [name, lines] of parsed) {
    counts[name] = countWords(lines.join('\n'));
    prose[name] = countWords(withoutTables(lines));
    if (name !== 'References') proseWords += prose[name];
  }
  const budgets = sectionBudgets(preset);
  const sections = (Object.keys(SECTION_CAPS) as Section[]).map((name) => {
    const words = prose[name] ?? 0;
    return {
      section: name,
      words,
      budget: budgets[name],
      cap: SECTION_CAPS[name],
      ok: words < SECTION_CAPS[name],
    };
  });
  const bodyTotal = BODY.reduce((total, name) => total + (prose[name] ?? 0), 0);
  const ratio = BODY.map((name) => {
    const actual = bodyTotal === 0 ? 0 : (prose[name] ?? 0) / bodyTotal;
    const target = RATIO_TARGETS[name] / WEIGHT_TOTAL;
    const delta = (actual - target) / target;
    return { section: name, actual, target, delta, ok: Math.abs(delta) <= RATIO_TOLERANCE };
  });
  const cap = WORD_CAPS[preset];
  const capOk = proseWords < cap;
  const ok = capOk && sections.every((row) => row.ok) && ratio.every((row) => row.ok);
  return { counts, prose, proseWords, cap, capOk, sections, ratio, ok };
};

const percent = (value: number): string => `${(value * 100).toFixed(1)}%`;

const budgetTable = (preset: Preset): string[] => {
  const budgets = sectionBudgets(preset);
  const lines = [
    `BUDGETS (${preset}, prose words excluding tables; total cap ${WORD_CAPS[preset]})`,
  ];
  for (const name of Object.keys(SECTION_CAPS) as Section[]) {
    lines.push(`${name}\t~${budgets[name]}\t(hard cap ${SECTION_CAPS[name]})`);
  }
  return lines;
};

export const runReviewRatioCheck = (argv: readonly string[], deps: Deps): number => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'review-ratio-check --preset standard --budgets',
      'review-ratio-check --preset standard --file .tmp/perform-literature-review/my-topic/root/review.md',
    )
  ) {
    return 0;
  }
  const parsed = parseArgs(argv);
  const preset = asEnum(requireString(parsed, 'preset', USAGE), PRESETS, '--preset');
  if (parsed['budgets'] === true) {
    deps.output.out(`${budgetTable(preset).join('\n')}\n`);
    return 0;
  }
  const file = requireString(parsed, 'file', USAGE);
  if (!deps.files.exists(file)) throw usageError(`file not found: ${file}`);
  const report = ratioReport(deps.files.read(file), preset);
  const lines = ['SECTION\tWORDS\tBUDGET\tCAP'];
  for (const row of report.sections) {
    lines.push(
      `${row.section}\t${row.words}\t~${row.budget}\t${row.cap} ${row.ok ? 'OK' : 'REVISE'}`,
    );
  }
  lines.push(
    `PROSE (excl. tables, References)\t${report.proseWords} / cap ${report.cap} ${report.capOk ? 'OK' : 'REVISE'}`,
  );
  lines.push('', 'RATIO CHECK (prose, excluding tables)');
  for (const row of report.ratio) {
    const sign = row.delta >= 0 ? '+' : '';
    lines.push(
      `${row.section}: actual=${percent(row.actual)} target=${percent(row.target)} delta=${sign}${percent(row.delta)} ${row.ok ? 'OK' : 'REVISE'}`,
    );
  }
  deps.output.out(`${lines.join('\n')}\n`);
  return report.ok ? 0 : 3;
};
