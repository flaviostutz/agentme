import path from 'node:path';

import { usageError } from '../shared/errors';

import type { FilesPort } from './ports';
import {
  asArray,
  asEnum,
  asObject,
  asSourceId,
  asString,
  optBoolean,
  optString,
  parseJson,
} from './validate';

export const ORIGINS = ['seed', 'search', 'backward', 'forward', 'grey', 'child'] as const;
export type Origin = (typeof ORIGINS)[number];

export const GREY_TIERS = ['T1', 'T2', 'T3'] as const;
export type GreyTier = (typeof GREY_TIERS)[number];

export type Venue = {
  name: string | null;
  isCore: boolean;
  isInDoaj: boolean;
  isSuspectedHijacked: boolean;
  listed: boolean;
};

export type Biblio = {
  volume: string | null;
  issue: string | null;
  firstPage: string | null;
  lastPage: string | null;
};

export type Candidate = {
  id: string;
  kind: 'scholarly' | 'grey';
  origin: Origin;
  originDetail: string | null;
  round: number;
  openalexId: string | null;
  doi: string | null;
  url: string | null;
  title: string;
  year: number | null;
  authors: string[];
  venue: Venue | null;
  publisher: string | null;
  workType: string | null;
  greyTier: GreyTier | null;
  citedByCount: number | null;
  percentile: number | null;
  fwci: number | null;
  isRetracted: boolean;
  biblio: Biblio | null;
  oaPdfUrl: string | null;
  // Every open-access https copy (PDFs first); absent in candidates merged before v1.1.
  oaUrls?: string[];
  abstract: string | null;
  referencedWorks: string[];
};

export const RELEVANCE = ['core', 'peripheral'] as const;
export const DECISIONS = ['include', 'exclude'] as const;
export const STAGES = ['title', 'abstract', 'fulltext'] as const;
export const EXCLUSION_REASONS = [
  'off-topic',
  'wrong-population',
  'wrong-context',
  'out-of-years',
  'language',
  'not-research',
  'duplicate',
  'no-access',
  'low-quality',
  'other',
] as const;

export type ScreeningEntry = {
  id: string;
  decision: (typeof DECISIONS)[number];
  stage: (typeof STAGES)[number];
  relevance: (typeof RELEVANCE)[number] | null;
  reason: (typeof EXCLUSION_REASONS)[number] | null;
};

export const DESIGNS = [
  'synthesis',
  'consensus',
  'experimental',
  'observational',
  'modelling',
  'conceptual',
  'qualitative',
  'opinion',
] as const;
export type Design = (typeof DESIGNS)[number];

export type AppraisalEntry = {
  id: string;
  design: Design;
  peerReviewed: boolean;
  fullText: 'full' | 'abstract-only';
  limitations: string | null;
};

export const dataFile = (run: string, name: string): string =>
  path.join(run, 'data', `${name}.json`);

export const readJsonFile = (files: FilesPort, file: string, fallback: unknown): unknown =>
  files.exists(file) ? parseJson(files.read(file), file) : fallback;

export const writeJsonFile = (files: FilesPort, file: string, value: unknown): void => {
  files.mkdirp(path.dirname(file));
  files.write(file, `${JSON.stringify(value, null, 2)}\n`);
};

export const loadCandidates = (files: FilesPort, run: string): Candidate[] =>
  asArray(readJsonFile(files, dataFile(run, 'candidates'), []), 'candidates.json') as Candidate[];

export const parseScreening = (value: unknown): ScreeningEntry[] =>
  asArray(value, 'screening.json').map((item, index) => {
    const where = `screening.json[${index}]`;
    const entry = asObject(item, where);
    const decision = asEnum(entry['decision'], DECISIONS, `${where}.decision`);
    const relevance =
      decision === 'include' ? asEnum(entry['relevance'], RELEVANCE, `${where}.relevance`) : null;
    const reason =
      decision === 'exclude' ? asEnum(entry['reason'], EXCLUSION_REASONS, `${where}.reason`) : null;
    return {
      id: asSourceId(entry['id'], `${where}.id`),
      decision,
      stage: asEnum(entry['stage'], STAGES, `${where}.stage`),
      relevance,
      reason,
    };
  });

// The latest decision per source wins (title, then abstract, then full text).
export const latestScreening = (
  entries: readonly ScreeningEntry[],
): Map<string, ScreeningEntry> => {
  const order = new Map(STAGES.map((stage, index) => [stage, index]));
  const latest = new Map<string, ScreeningEntry>();
  for (const entry of entries) {
    const current = latest.get(entry.id);
    if (current === undefined || (order.get(entry.stage) ?? 0) >= (order.get(current.stage) ?? 0)) {
      latest.set(entry.id, entry);
    }
  }
  return latest;
};

export const loadScreening = (files: FilesPort, run: string): ScreeningEntry[] =>
  parseScreening(readJsonFile(files, dataFile(run, 'screening'), []));

export const parseAppraisal = (value: unknown): AppraisalEntry[] =>
  asArray(value, 'appraisal.json').map((item, index) => {
    const where = `appraisal.json[${index}]`;
    const entry = asObject(item, where);
    const peerReviewed = optBoolean(entry['peerReviewed'], `${where}.peerReviewed`);
    if (peerReviewed === undefined) throw usageError(`${where}.peerReviewed is required`);
    return {
      id: asSourceId(entry['id'], `${where}.id`),
      design: asEnum(entry['design'], DESIGNS, `${where}.design`),
      peerReviewed,
      fullText: asEnum(entry['fullText'], ['full', 'abstract-only'] as const, `${where}.fullText`),
      limitations: optString(entry['limitations'], `${where}.limitations`) ?? null,
    };
  });

export const loadAppraisal = (files: FilesPort, run: string): Map<string, AppraisalEntry> =>
  new Map(
    parseAppraisal(readJsonFile(files, dataFile(run, 'appraisal'), [])).map((entry) => [
      entry.id,
      entry,
    ]),
  );

export const requireRun = (files: FilesPort, run: string): string => {
  const dir = asString(run, '--run');
  if (!files.exists(dir)) throw usageError(`--run folder does not exist: ${dir}`);
  return dir;
};
