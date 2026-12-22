import { ANALYSIS_FILE, CANDIDATES_FILE, CONFIG_FILE, SCHEMA_VERSION } from '../shared/constants';
import type { Action } from '../shared/skill-commons';
import type { Analysis, CandidateFinding, Candidates, Config } from '../shared/types';

import { joinPath, readJson, refId, runDirOf } from './files';
import type { Deps } from './ports';

export type Run = {
  dir: string;
  config: Config;
  candidates: Candidates;
  pending: Map<string, CandidateFinding>;
  analysis: Analysis;
};

export const loadRun = async (deps: Deps, outDir: string): Promise<Run> => {
  const dir = await runDirOf(deps.store, deps.cwd, outDir);
  const candidates = await readJson<Candidates>(deps.store, joinPath(dir, CANDIDATES_FILE));
  const config = await readJson<Config>(deps.store, joinPath(dir, CONFIG_FILE));
  const analysisPath = joinPath(dir, ANALYSIS_FILE);
  const analysis = (await deps.store.exists(analysisPath))
    ? await readJson<Analysis>(deps.store, analysisPath)
    : { schema_version: SCHEMA_VERSION, actions: [] as Action[] };
  return {
    dir,
    config,
    candidates,
    pending: new Map(candidates.pending.map((item) => [refId(item), item])),
    analysis,
  };
};
