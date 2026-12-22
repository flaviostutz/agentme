import {
  ACTIONS_FILE,
  CHAT_EXTRA_WORDS,
  CHAT_FILE,
  GENERATOR,
  REPORT_FILE,
} from '../shared/constants';
import { usageError } from '../shared/errors';
import {
  buildStandardFile,
  CHAT_MAX_WORDS,
  escapeMarkdown,
  isStandardFileError,
} from '../shared/skill-commons';
import type { Action, ActionsFile } from '../shared/skill-commons';

import { parseArgs, requireValue } from './args';
import { joinPath, readActionRecords, resolvePath } from './files';
import {
  coverageErrors,
  coverageOf,
  dependencyErrors,
  enrich,
  isPlaceholder,
  placeholderFor,
} from './plan';
import type { Command, Deps } from './ports';
import { loadRun } from './run';
import { compareActions } from './standard-compare';
import { renderActionsChat, renderActionsReport } from './standard-render';
import { orderActions } from './standard-rules';
import type { Run } from './run';
import { validateAction } from './validate-action';

type Previous = { actions: Action[]; warning?: string };

const readPrevious = async (deps: Deps, path: string): Promise<Previous> => {
  const abs = resolvePath(deps.cwd, path);
  const file = (await deps.store.isDirectory(abs)) ? joinPath(abs, ACTIONS_FILE) : abs;
  if (!(await deps.store.exists(file))) throw usageError(`--previous ${file} does not exist`);
  try {
    return { actions: await readActionRecords(deps.store, file) };
  } catch (error) {
    if (!isStandardFileError(error)) throw error;
    return {
      actions: [],
      warning: `previous plan ${file} could not be compared (${error.message.split('\n')[0]}); the changelog is empty`,
    };
  }
};

const detailedActions = (run: Run, errors: string[]): Action[] =>
  run.analysis.actions.map((action, index, all) => {
    errors.push(
      ...validateAction(action, index, {
        config: run.config,
        pending: run.pending,
        others: all.filter((other) => other !== action),
      }),
    );
    return action;
  });

const placeholdersFor = (run: Run, uncovered: readonly string[]): Action[] =>
  run.candidates.clusters.flatMap((cluster) => {
    const members = run.candidates.pending.filter(
      (item) => item.cluster === cluster.id && uncovered.includes(`${item.producer}:${item.key}`),
    );
    return members.length === 0 ? [] : [placeholderFor(cluster.id, cluster.label, members)];
  });

const decorate = (
  chat: string,
  summary: string | undefined,
  listedOnly: number,
  runDir: string,
): string => {
  const links = ['chat.md', 'actions.md', 'actions.json']
    .map((name) => `[${name}](${joinPath(runDir, name)})`)
    .join(' · ');
  const lines = chat.trimEnd().split('\n');
  const at = lines.findIndex((line) => /^\d+ actions:/.test(line));
  const withSummary =
    summary === undefined || at === -1
      ? lines
      : [
          ...lines.slice(0, at + 1),
          '',
          `**Summary.** ${escapeMarkdown(summary)}`,
          ...lines.slice(at + 1),
        ];
  return [
    `Files: ${links}`,
    '',
    ...withSummary,
    ...(listedOnly === 0
      ? []
      : [
          '',
          `${listedOnly} action(s) are only listed, not detailed. Ask to detail the next ones (refine --out-dir ${runDir} --next 3).`,
        ]),
    '',
    `Files: ${links}`,
    '',
  ].join('\n');
};

const maxRowsOf = (value: string | undefined, fallback: number): number => {
  const rows = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(rows) || rows < 1) throw usageError('--max-rows must be an integer >= 1');
  return rows;
};

const planFile = (
  run: Run,
  ordered: Action[],
  resolved: readonly Action[],
  previousWarning: string | undefined,
  generatedAt: string,
): ActionsFile =>
  buildStandardFile({
    kind: 'actions',
    generatedAt,
    generator: GENERATOR,
    required: ['key', 'title', 'findings'],
    records: ordered,
    scope: {
      findings_files: run.candidates.findings_files.map((item) => item.path),
      producers: run.candidates.findings_files.map((item) => item.producer),
      today: run.candidates.today,
      urgency_days: run.config.urgency_days,
      no_longer_pending: run.candidates.not_pending,
    },
    warnings: [
      ...run.candidates.warnings,
      ...(previousWarning === undefined ? [] : [previousWarning]),
      ...(resolved.length === 0
        ? []
        : [
            `${resolved.length} action(s) of the previous plan have no counterpart and are listed as no longer pending`,
          ]),
    ],
  });

export const runBuild: Command = async (argv, deps) => {
  const args = parseArgs(argv, {
    values: ['out-dir', 'previous', 'max-rows'],
    flags: ['placeholders'],
  });
  const run = await loadRun(deps, requireValue(args, 'out-dir'));
  const maxRows = maxRowsOf(args.values['max-rows'], run.config.max_rows);

  const errors: string[] = [];
  const detailed = detailedActions(run, errors);
  if (errors.length > 0)
    throw usageError(`INVALID ANALYSIS\n${errors.map((error) => `- ${error}`).join('\n')}`);

  const covered = coverageOf(run.pending, detailed);
  const placeholders = args.flags.has('placeholders')
    ? placeholdersFor(run, covered.uncovered)
    : [];
  const all = [...detailed, ...placeholders];
  const problems = [...coverageErrors(coverageOf(run.pending, all)), ...dependencyErrors(all)];
  if (problems.length > 0) {
    throw usageError(
      `NOT BUILT\n${problems.map((problem) => `- ${problem}`).join('\n')}${
        covered.uncovered.length > 0 && placeholders.length === 0
          ? '\nAdd the missing actions with upsert-action, or build with --placeholders to list them as not detailed.'
          : ''
      }`,
    );
  }

  const enriched = all.map((action) =>
    enrich(action, run.pending, run.config, run.candidates.today),
  );
  const previous =
    args.values.previous === undefined ? undefined : await readPrevious(deps, args.values.previous);
  const compared = previous === undefined ? undefined : compareActions(previous.actions, enriched);
  const ordered = orderActions(compared?.actions ?? enriched);
  const resolved = compared?.resolved ?? [];

  const file = planFile(run, ordered, resolved, previous?.warning, deps.now().toISOString());

  const listedOnly = ordered.filter(isPlaceholder).length;
  const chat = decorate(
    renderActionsChat(file, {
      maxRows,
      maxWords: CHAT_MAX_WORDS - CHAT_EXTRA_WORDS,
      reportName: REPORT_FILE,
    }),
    run.analysis.executive_summary,
    listedOnly,
    run.dir,
  );
  await deps.store.writeStandard(joinPath(run.dir, ACTIONS_FILE), file);
  await deps.store.writeText(joinPath(run.dir, CHAT_FILE), chat);
  await deps.store.writeText(joinPath(run.dir, REPORT_FILE), renderActionsReport(file, resolved));
  deps.out(`${chat}results-path: ${run.dir}/\n`);
  return 0;
};
