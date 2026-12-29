import { usageError } from '../shared/errors';

import { inTextNarrative } from './apa';
import { parseArgs, printHelpIfRequested, requireString } from './args';
import {
  type AppraisalEntry,
  type Candidate,
  dataFile,
  type Design,
  loadAppraisal,
  loadCandidates,
  latestScreening,
  loadScreening,
  requireRun,
  type ScreeningEntry,
  writeJsonFile,
} from './model';
import type { Deps } from './ports';

const USAGE = 'score --run <node-dir> [--now-year <yyyy>] [--top <n>]';

// Scoring version 2 (adds the conceptual design level). Changing any constant below requires a new version (references/scoring.md).
export const SCORING_VERSION = 2;
export const IMPACT_WEIGHT = 0.45;
export const QUALITY_WEIGHT = 0.55;
export const RELEVANCE_FACTOR = { core: 1, peripheral: 0.6 } as const;
export const DESIGN_LEVEL: Record<Design, number> = {
  synthesis: 1,
  consensus: 1,
  experimental: 0.85,
  observational: 0.7,
  modelling: 0.65,
  conceptual: 0.6,
  qualitative: 0.5,
  opinion: 0.25,
};
export const GREY_IMPACT = { T1: 0.8, T2: 0.5, T3: 0.2 } as const;
export const NEUTRAL_IMPACT = 0.5;
export const REDUCED_VENUE = 0.8;
export const TOO_RECENT_YEARS = 2;

export type Scored = {
  id: string;
  cite: string;
  kind: Candidate['kind'];
  year: number | null;
  design: Design;
  relevance: 'core' | 'peripheral';
  citedByCount: number | null;
  impact: number;
  quality: number;
  score: number;
  flags: string[];
};

export type ExcludedByRule = { id: string; reason: 'retracted' | 'suspected-hijacked-venue' };

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

export const provisionalDesign = (candidate: Candidate): Design => {
  if (candidate.kind === 'grey') {
    if (candidate.greyTier === 'T1') return 'consensus';
    return candidate.greyTier === 'T2' ? 'observational' : 'opinion';
  }
  return candidate.workType === 'review' ? 'synthesis' : 'observational';
};

export const impactOf = (candidate: Candidate, nowYear: number, flags: string[]): number => {
  if (candidate.kind === 'grey') return GREY_IMPACT[candidate.greyTier ?? 'T3'];
  if (candidate.year !== null && candidate.year > nowYear - TOO_RECENT_YEARS) {
    flags.push('too-recent');
    return NEUTRAL_IMPACT;
  }
  if (candidate.percentile === null) {
    flags.push('no-impact-data');
    return NEUTRAL_IMPACT;
  }
  return candidate.percentile;
};

export const venueFactor = (
  candidate: Candidate,
  appraisal: AppraisalEntry | undefined,
  flags: string[],
): number => {
  if (candidate.kind === 'grey') return 1;
  const preprint = candidate.workType === 'preprint' || appraisal?.peerReviewed === false;
  if (preprint) {
    flags.push('not-peer-reviewed');
    return REDUCED_VENUE;
  }
  const { venue } = candidate;
  if (venue === null || !(venue.isCore || venue.isInDoaj || venue.listed)) {
    flags.push('uncurated-venue');
    return REDUCED_VENUE;
  }
  return 1;
};

export const scoreCandidate = (
  candidate: Candidate,
  screening: ScreeningEntry,
  appraisal: AppraisalEntry | undefined,
  nowYear: number,
): Scored => {
  const flags: string[] = [];
  if (appraisal === undefined) flags.push('provisional');
  if (appraisal?.fullText === 'abstract-only') flags.push('abstract-only');
  const design = appraisal?.design ?? provisionalDesign(candidate);
  const relevance = screening.relevance ?? 'peripheral';
  const impact = impactOf(candidate, nowYear, flags);
  const quality = DESIGN_LEVEL[design] * venueFactor(candidate, appraisal, flags);
  const score = RELEVANCE_FACTOR[relevance] * (IMPACT_WEIGHT * impact + QUALITY_WEIGHT * quality);
  return {
    id: candidate.id,
    cite: inTextNarrative(candidate),
    kind: candidate.kind,
    year: candidate.year,
    design,
    relevance,
    citedByCount: candidate.citedByCount,
    impact: round3(impact),
    quality: round3(quality),
    score: round3(score),
    flags,
  };
};

export type ScoreReport = {
  scoringVersion: number;
  snapshotDate: string;
  nowYear: number;
  sources: Scored[];
  excludedByRule: ExcludedByRule[];
};

export const scoreRun = (
  candidates: readonly Candidate[],
  screening: readonly ScreeningEntry[],
  appraisal: ReadonlyMap<string, AppraisalEntry>,
  nowYear: number,
  snapshotDate: string,
): ScoreReport => {
  const latest = latestScreening(screening);
  const sources: Scored[] = [];
  const excludedByRule: ExcludedByRule[] = [];
  for (const candidate of candidates) {
    const entry = latest.get(candidate.id);
    if (entry?.decision !== 'include') continue;
    if (candidate.isRetracted) {
      excludedByRule.push({ id: candidate.id, reason: 'retracted' });
    } else if (candidate.venue?.isSuspectedHijacked === true) {
      excludedByRule.push({ id: candidate.id, reason: 'suspected-hijacked-venue' });
    } else {
      sources.push(scoreCandidate(candidate, entry, appraisal.get(candidate.id), nowYear));
    }
  }
  sources.sort(
    (left, right) =>
      right.score - left.score || left.id.localeCompare(right.id, 'en', { numeric: true }),
  );
  return { scoringVersion: SCORING_VERSION, snapshotDate, nowYear, sources, excludedByRule };
};

const cell = (value: number | null): string => (value === null ? 'n/a' : String(value));

export const scoresTable = (report: ScoreReport, top: number): string => {
  const lines = [
    '| ID | Source | Type | Cites (raw) | Impact | Quality | Rel | Score | Flags |',
    '|---|---|---|---|---|---|---|---|---|',
  ];
  for (const source of report.sources.slice(0, top)) {
    const type = source.kind === 'grey' ? `grey ${source.design}` : source.design;
    lines.push(
      `| ${source.id} | ${source.cite} | ${type} | ${cell(source.citedByCount)} | ${source.impact} | ${source.quality} | ${source.relevance} | ${source.score} | ${source.flags.join(', ')} |`,
    );
  }
  return `${lines.join('\n')}\n`;
};

const intFlag = (
  value: string | true | undefined,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number => {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw usageError(`--${name} must be an integer from ${min} to ${max}`);
  }
  return parsed;
};

export const runScore = (argv: readonly string[], deps: Deps): number => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'score --run .tmp/perform-literature-review/my-topic/root',
      'score --run .tmp/perform-literature-review/my-topic/root --top 30',
    )
  ) {
    return 0;
  }
  const parsed = parseArgs(argv);
  const run = requireRun(deps.files, requireString(parsed, 'run', USAGE));
  const today = deps.clock.today();
  const nowYear = intFlag(parsed['now-year'], 'now-year', Number(today.slice(0, 4)), 1900, 3000);
  const top = intFlag(parsed['top'], 'top', 1000, 1, 1000);
  const report = scoreRun(
    loadCandidates(deps.files, run),
    loadScreening(deps.files, run),
    loadAppraisal(deps.files, run),
    nowYear,
    today,
  );
  writeJsonFile(deps.files, dataFile(run, 'scores'), report);
  deps.output.out(scoresTable(report, top));
  return 0;
};
