import nodePath from 'node:path';

import {
  SCHEMA_VERSION,
  ACTIONS_FILE,
  CANDIDATES_FILE,
  CONFIG_FILE,
  RUN_ROOT,
} from '../shared/constants';
import { needsAnswer, usageError } from '../shared/errors';
import {
  FINDING_STATUSES,
  formatIssue,
  isStandardFileError,
  SEVERITIES,
} from '../shared/skill-commons';
import type { Finding, FindingsFile } from '../shared/skill-commons';
import type { CandidateFinding, Candidates, Config } from '../shared/types';

import { parseArgs } from './args';
import type { ClusterItem } from './clusters';
import { buildClusters } from './clusters';
import { defaultConfig, parseConfig } from './config';
import { dayOf, isIsoDate, stampOf } from './dates';
import { joinPath, readJson, resolvePath, writeJson } from './files';
import {
  applyAssumptions,
  asSeverity,
  isPending,
  missingValues,
  producerConflicts,
  urgencyOf,
} from './standard-rules';
import type { AssumedAnswers } from './standard-rules';
import type { Command, Deps } from './ports';

type Loaded = { path: string; file: FindingsFile };

const readFindings = async (deps: Deps, paths: readonly string[]): Promise<Loaded[]> => {
  const resolved = await Promise.all(
    paths.map(async (path) => {
      const abs = resolvePath(deps.cwd, path);
      return (await deps.store.isDirectory(abs)) ? joinPath(abs, 'findings.json') : abs;
    }),
  );
  return Promise.all(
    resolved.map(async (path) => {
      if (!(await deps.store.exists(path))) throw usageError(`${path} does not exist`);
      try {
        return {
          path,
          file: (await deps.store.readStandard(path, 'findings')) as FindingsFile,
        };
      } catch (error) {
        if (isStandardFileError(error)) {
          throw usageError(`${error.halt ? 'HALT: ' : ''}${error.message}`);
        }
        throw error;
      }
    }),
  );
};

const ANSWER_CHECKS: Record<string, { ok: (value: string) => boolean; hint: string }> = {
  severity: {
    ok: (v) => (SEVERITIES as readonly string[]).includes(v),
    hint: SEVERITIES.join(', '),
  },
  status: {
    ok: (v) => (FINDING_STATUSES as readonly string[]).includes(v),
    hint: FINDING_STATUSES.join(', '),
  },
  target_date: {
    ok: (v) => v === 'none' || isIsoDate(v),
    hint: 'YYYY-MM-DD or none',
  },
};

const answerOf = (spec: string, pair: string): [string, string] => {
  const [name, value] = pair.split('=');
  const check = ANSWER_CHECKS[name];
  if (check === undefined) throw usageError(`--assume: unknown attribute ${name}`);
  if (value === undefined || value === '') {
    throw usageError(`--assume ${spec}: ${pair} is not name=value`);
  }
  if (!check.ok(value)) throw usageError(`--assume: ${name} must be ${check.hint}`);
  return [name, value];
};

const answersOf = (spec: string, producers: ReadonlySet<string>): [string, AssumedAnswers] => {
  const colon = spec.indexOf(':');
  const producer = colon === -1 ? spec : spec.slice(0, colon);
  if (!producers.has(producer)) {
    throw usageError(`--assume names ${producer}, which is no producer`);
  }
  const pairs = colon === -1 ? [] : spec.slice(colon + 1).split(',');
  const answers = pairs
    .map((pair) => answerOf(spec, pair))
    .filter(([name, value]) => !(name === 'target_date' && value === 'none'));
  return [producer, Object.fromEntries(answers)];
};

// Asks once per producer (rule 07 of agentme-edr-021): exits 3 with the questions until every
// producer with missing values has an answer or the defaults were accepted.
const withAssumptions = (
  loaded: readonly Loaded[],
  assume: readonly string[],
  acceptDefaults: boolean,
): Loaded[] => {
  const producers = new Set(loaded.map(({ file }) => file.generator));
  const answers = new Map(assume.map((spec) => answersOf(spec, producers)));
  const pending = loaded.filter(
    ({ file }) => missingValues(file).length > 0 && !acceptDefaults && !answers.has(file.generator),
  );
  if (pending.length > 0) {
    const lines = pending.map(({ file }) => {
      const names = [...new Set(missingValues(file).flatMap((item) => item.attributes))];
      return `- ${file.generator}: ${missingValues(file).length} finding(s) lack ${names.join(', ')}`;
    });
    throw needsAnswer(
      [
        'NEEDS ANSWER: ask the user once per producer. Nothing was written.',
        ...lines,
        'Proposed defaults: severity=medium, status=open, target_date=none.',
        'Re-run with --assume <producer>:severity=<v>,status=<v>,target_date=<YYYY-MM-DD|none> per producer, or --assume-defaults to accept the defaults.',
      ].join('\n'),
    );
  }
  return loaded.map(({ path, file }) => ({
    path,
    file: applyAssumptions(file, answers.get(file.generator) ?? {}),
  }));
};

const candidateOf = (
  loaded: Loaded,
  record: Finding,
  today: string,
  config: Config,
): CandidateFinding => ({
  producer: loaded.file.generator,
  key: record.key,
  title: record.title,
  source_file: loaded.path,
  severity: asSeverity(record.severity),
  status: record.status ?? 'open',
  urgency: urgencyOf(record.severity, record.target_date, today, config.urgency_rules),
  cluster: '',
  ...(record.support_group === undefined ? {} : { support_group: record.support_group }),
  ...(record.type === undefined ? {} : { type: record.type }),
  ...(record.resource === undefined ? {} : { resource: record.resource }),
  ...(record.target_date === undefined ? {} : { target_date: record.target_date }),
  ...(record.target_source === undefined ? {} : { target_source: record.target_source }),
  ...(record.target_link === undefined ? {} : { target_link: record.target_link }),
  ...(record.number === undefined ? {} : { number: record.number }),
  ...(record.state === undefined ? {} : { state: record.state }),
  ...(record.members === undefined ? {} : { members: record.members }),
  ...(record.url === undefined ? {} : { url: record.url }),
  ...(record.system === undefined ? {} : { system: record.system }),
  ...(record.description === undefined ? {} : { description: record.description }),
  ...(record.assumed === undefined ? {} : { assumed: record.assumed }),
});

const latestPreviousPlan = async (
  deps: Deps,
  runRoot: string,
  current: string,
): Promise<string | null> => {
  const folders = await deps.store.listFolders(runRoot);
  const names = folders.filter((name) => name !== current);
  const withPlan = await Promise.all(
    names.map(async (name) => ({
      name,
      path: joinPath(runRoot, name, ACTIONS_FILE),
      has: await deps.store.exists(joinPath(runRoot, name, ACTIONS_FILE)),
    })),
  );
  return (
    [...withPlan].filter((item) => item.has).sort((a, b) => b.name.localeCompare(a.name))[0]
      ?.path ?? null
  );
};

const freeRunName = async (deps: Deps, root: string, name: string): Promise<string> => {
  const next = async (n: number): Promise<string> => {
    const candidate = n === 1 ? name : `${name}-${n}`;
    return (await deps.store.exists(joinPath(root, candidate))) ? next(n + 1) : candidate;
  };
  return next(1);
};

const loadConfig = async (deps: Deps, path: string | undefined): Promise<Config> => {
  if (path === undefined) return defaultConfig();
  return parseConfig(await readJson<unknown>(deps.store, resolvePath(deps.cwd, path)), path);
};

const summaryOf = (
  candidates: Candidates,
  runDir: string,
  configPath: string | undefined,
): string =>
  [
    `config: ${configPath ?? 'none, generic defaults apply'}`,
    `run-dir: ${runDir}`,
    ...candidates.findings_files.map(
      (item) => `findings: ${item.producer}, ${item.records} record(s), ${item.path}`,
    ),
    `pending: ${candidates.pending.length} finding(s); no longer pending: ${candidates.not_pending.length}`,
    ...candidates.clusters.map(
      (cluster) =>
        `cluster ${cluster.rank}: ${cluster.id} (${cluster.label}), ${cluster.findings.length} finding(s), ${cluster.urgency}${cluster.suggested_detail ? ', detail first' : ''}`,
    ),
    ...candidates.warnings.map((text) => `warning: ${text}`),
    candidates.previous_candidate === null
      ? 'previous-candidate: none found'
      : `previous-candidate: ${candidates.previous_candidate} (ask the user before using it with build --previous)`,
    '',
  ].join('\n');

export const runCandidates: Command = async (argv, deps) => {
  const args = parseArgs(argv, {
    values: ['config', 'out-dir', 'run-name', 'today', 'detail'],
    lists: ['findings', 'assume'],
    flags: ['assume-defaults'],
  });
  const paths = args.lists.findings ?? [];
  if (paths.length === 0) {
    throw usageError(
      'usage: candidates --findings <findings.json|folder> [--findings ...] [--config <file>]',
    );
  }
  const today = args.values.today ?? dayOf(deps.now());
  if (!isIsoDate(today)) throw usageError('--today must be YYYY-MM-DD');
  const baseConfig = await loadConfig(deps, args.values.config);
  const detail =
    args.values.detail === undefined ? baseConfig.detail_top : Number(args.values.detail);
  if (!Number.isInteger(detail) || detail < 0) throw usageError('--detail must be an integer >= 0');
  const config: Config = { ...baseConfig, detail_top: detail };

  const loaded = await readFindings(deps, paths);
  const conflicts = producerConflicts(loaded.map(({ path, file }) => ({ path, file })));
  if (conflicts.length > 0) {
    throw usageError(`HALT: ${conflicts.map((issue) => formatIssue(issue)).join('\n')}`);
  }
  const assumed = withAssumptions(
    loaded,
    args.lists.assume ?? [],
    args.flags.has('assume-defaults'),
  );

  const all = assumed.flatMap((item) => item.file.records.map((record) => ({ item, record })));
  const pendingRows = all.filter(({ record }) => isPending(record));
  const items: ClusterItem[] = pendingRows.map(({ item, record }) => ({
    ref: { producer: item.file.generator, key: record.key },
    record,
    urgency: urgencyOf(record.severity, record.target_date, today, config.urgency_rules),
  }));
  const { clusters, clusterOf } = buildClusters(items, config.cluster_by, config.detail_top);
  const pending = pendingRows.map(({ item, record }) => ({
    ...candidateOf(item, record, today, config),
    cluster: clusterOf.get(`${item.file.generator}:${record.key}`) ?? '',
  }));
  const notPending = all
    .filter(({ record }) => !isPending(record))
    .map(({ item, record }) => ({
      producer: item.file.generator,
      key: record.key,
      status: record.status ?? 'open',
    }));

  const runRoot = resolvePath(deps.cwd, RUN_ROOT);
  const runDir =
    args.values['out-dir'] === undefined
      ? joinPath(
          runRoot,
          await freeRunName(deps, runRoot, args.values['run-name'] ?? stampOf(deps.now())),
        )
      : resolvePath(deps.cwd, args.values['out-dir']);
  const warnings = [
    ...assumed.flatMap(({ file }) => file.warnings.map((text) => `${file.generator}: ${text}`)),
    ...(notPending.length === 0
      ? []
      : [
          `${notPending.length} finding(s) are resolved or closed: not planned, shown as no longer pending`,
        ]),
  ];
  const candidates: Candidates = {
    schema_version: SCHEMA_VERSION,
    today,
    findings_files: assumed.map(({ path, file }) => ({
      path,
      producer: file.generator,
      records: file.records.length,
    })),
    pending,
    not_pending: notPending,
    clusters,
    warnings,
    previous_candidate: await latestPreviousPlan(deps, runRoot, nodePath.basename(runDir)),
    how_to_sources: config.how_to_sources,
  };
  await writeJson(deps.store, joinPath(runDir, CANDIDATES_FILE), candidates);
  await writeJson(deps.store, joinPath(runDir, CONFIG_FILE), config);
  deps.out(summaryOf(candidates, runDir, args.values.config));
  return 0;
};
