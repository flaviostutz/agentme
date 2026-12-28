// Scans one skill: clean copy, pinned static scan, parse, baseline review.
import path from 'node:path';

import type { CleanCopy } from '../adapters/connectors/local-fs/clean-copy';
import {
  type RunResult,
  type ScanRequest,
  ToolMissingError,
} from '../adapters/connectors/uvx/skillspector';
import { BASELINE_FILE } from '../shared/constants';

import { type BaselineReview, parseBaseline, reviewBaseline } from './baseline';
import { ContractError, type ScanResult, parseScan } from './scan-result';

export type Ports = {
  copySkill: (dir: string) => Promise<CleanCopy>;
  removeCopy: (copy: CleanCopy) => Promise<void>;
  scan: (request: ScanRequest) => Promise<RunResult>;
  // Undefined when the file does not exist.
  readText: (file: string) => Promise<string | undefined>;
};

export type SkillRef = { readonly name: string; readonly dir: string };

export type SkillOutcome = {
  readonly name: string;
  readonly dir: string;
  readonly rawFile: string;
  readonly links: readonly string[];
  readonly scan?: ScanResult;
  readonly review?: BaselineReview;
  readonly hasBaseline: boolean;
  // Set when this skill could not be scanned; the run goes on with the other skills.
  readonly failure?: string;
};

// Raised for failures that make every later scan meaningless: a missing tool or a changed contract.
export class HaltError extends Error {
  name = 'HaltError';
}

export type ScanOptions = { readonly runDir: string; readonly osvDb?: string };

const firstLine = (text: string): string => text.trim().split('\n').at(-1)?.slice(0, 200) ?? '';

const outcomeBase = (skill: SkillRef, options: ScanOptions): SkillOutcome => ({
  name: skill.name,
  dir: skill.dir,
  rawFile: path.join(options.runDir, `${skill.name}.skillspector.json`),
  links: [],
  hasBaseline: false,
});

const scanCopy = async (
  ports: Ports,
  skill: SkillRef,
  options: ScanOptions,
  copy: CleanCopy,
): Promise<SkillOutcome> => {
  const base = { ...outcomeBase(skill, options), links: copy.links };
  const baselineFile = path.join(skill.dir, BASELINE_FILE);
  const baselineText = await ports.readText(baselineFile);
  const run = await ports.scan({
    skillDir: copy.dir,
    outputFile: base.rawFile,
    baselineFile: baselineText === undefined ? undefined : baselineFile,
    osvDb: options.osvDb,
  });
  const raw = await ports.readText(base.rawFile);
  if (raw === undefined) {
    return { ...base, failure: `no scan output (exit ${run.code}): ${firstLine(run.stderr)}` };
  }
  const scan = parseScan(raw);
  const hasBaseline = baselineText !== undefined;
  return {
    ...base,
    scan,
    hasBaseline,
    review: hasBaseline ? reviewBaseline(parseBaseline(baselineText), scan) : undefined,
  };
};

export const scanSkill = async (
  ports: Ports,
  skill: SkillRef,
  options: ScanOptions,
): Promise<SkillOutcome> => {
  const copy = await ports.copySkill(skill.dir);
  try {
    return await scanCopy(ports, skill, options, copy);
  } catch (error) {
    if (error instanceof ContractError || error instanceof ToolMissingError) {
      throw new HaltError(error.message);
    }
    return { ...outcomeBase(skill, options), links: copy.links, failure: (error as Error).message };
  } finally {
    await ports.removeCopy(copy);
  }
};
