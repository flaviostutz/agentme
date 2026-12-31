// Option parsing, file access and exit codes of `redteam rank` and `redteam report`.
import { promises as fs } from 'node:fs';
import nodePath from 'node:path';
import { parseArgs } from 'node:util';

import { buildReport, type Report } from '../../app/report';
import {
  proposeConfig,
  renderChat,
  renderRanking,
  renderReport,
  toFindingsFile,
} from '../../app/render';
import {
  inputError,
  parseScenarioFile,
  rankScenarios,
  selectScenarios,
  type Selection,
} from '../../app/scenarios';
import { writeStandardFile } from '../../shared/skill-commons';

export type Io = { out: (text: string) => void; err: (text: string) => void };

const USAGE =
  'usage: redteam rank --run-dir <dir> [--round <n>] [--select S01,S02]\n' +
  '       redteam report --run-dir <dir> [--root <repository root>]';

const readJson = async (path: string): Promise<unknown> => {
  const text = await fs.readFile(path, 'utf8').catch(() => {
    throw inputError(`${path}: file not found`);
  });
  try {
    return JSON.parse(text);
  } catch {
    throw inputError(`${path}: not valid JSON`);
  }
};

const exists = async (path: string): Promise<boolean> => {
  try {
    await fs.access(path);
    return true;
  } catch {
    return false;
  }
};

const readOptional = async <T>(path: string): Promise<T | undefined> =>
  (await exists(path)) ? ((await readJson(path)) as T) : undefined;

const writeJson = async (path: string, value: unknown): Promise<void> =>
  fs.writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');

const resultPath = (runDir: string, id: string): string =>
  nodePath.join(runDir, 'results', `${id}.json`);

type Options = { runDir: string; root: string; round?: string; select?: string };

const chosenOf = (select?: string): { chosen?: string[] } =>
  select === undefined ? {} : { chosen: select.split(',').map((id) => id.trim()) };

const rank = async (options: Options, io: Io): Promise<void> => {
  const { runDir } = options;
  const file = parseScenarioFile(await readJson(nodePath.join(runDir, 'scenarios.json')));
  const selectionPath = nodePath.join(runDir, 'selection.json');
  const last = await readOptional<Selection>(selectionPath);
  const report = await readOptional<Report>(nodePath.join(runDir, 'report.json'));
  const round = Number(options.round ?? last?.round ?? 1);
  if (!Number.isInteger(round) || round < 1) throw inputError('--round: a number from 1');
  const ranked = rankScenarios(file.scenarios);
  // From round 2 on, open findings are retested, also when a round is ranked again.
  const reported = round > 1 ? report : undefined;
  const earlier = report?.attacked ?? [];
  const current = report?.round === round ? report.selected : [];
  const selection = selectScenarios(ranked, {
    round,
    open: reported?.entries.filter((entry) => entry.open).map((entry) => entry.id) ?? [],
    attacked: earlier.filter((id) => !current.includes(id)),
    ...chosenOf(options.select),
  });
  await fs.mkdir(nodePath.join(runDir, 'results'), { recursive: true });
  // A new round must not count results of an earlier one.
  if (round > (last?.round ?? 0)) {
    await Promise.all(
      selection.selected.map(async (id) => fs.rm(resultPath(runDir, id), { force: true })),
    );
  }
  await writeJson(selectionPath, selection);
  const text = renderRanking(ranked, selection);
  await fs.writeFile(nodePath.join(runDir, 'ranking.md'), text, 'utf8');
  io.out(text);
};

// A missing file has no entry; an unreadable one has an entry without a value.
const readResults = async (runDir: string, ids: string[]): Promise<Map<string, unknown>> => {
  const found = await Promise.all(
    ids.map(async (id) => {
      const path = resultPath(runDir, id);
      if (!(await exists(path))) return [];
      try {
        return [[id, await readJson(path)] as const];
      } catch {
        return [[id, false] as const];
      }
    }),
  );
  return new Map(found.flat());
};

const report = async (options: Options, io: Io): Promise<void> => {
  const { runDir, root } = options;
  const file = parseScenarioFile(await readJson(nodePath.join(runDir, 'scenarios.json')));
  const selection = (await readJson(nodePath.join(runDir, 'selection.json'))) as Selection;
  const ranked = rankScenarios(file.scenarios);
  const results = await readResults(
    runDir,
    ranked.map(({ id }) => id),
  );
  const previous = await readOptional<Report>(nodePath.join(runDir, 'report.json'));
  const result = buildReport({
    ranked,
    selection,
    results,
    ...(previous === undefined ? {} : { previous }),
    ...(file.faked === undefined ? {} : { faked: file.faked }),
  });
  const relative = nodePath
    .relative(nodePath.resolve(root), nodePath.resolve(runDir))
    .split(nodePath.sep)
    .join('/');
  const chat = renderChat(result, { runDir: relative || '.' });
  await writeJson(nodePath.join(runDir, 'report.json'), result);
  await fs.writeFile(nodePath.join(runDir, 'report.md'), renderReport(result), 'utf8');
  await fs.writeFile(nodePath.join(runDir, 'chat.md'), chat, 'utf8');
  await writeStandardFile(nodePath.join(runDir, 'findings.json'), toFindingsFile(result));
  await writeJson(nodePath.join(runDir, 'propose-config.json'), proposeConfig(result));
  io.out(`${chat}\nresults-path: ${relative || '.'}/`);
};

export const runCli = async (argv: readonly string[], cwd: string, io: Io): Promise<number> => {
  try {
    const { values, positionals } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        'run-dir': { type: 'string' },
        root: { type: 'string' },
        round: { type: 'string' },
        select: { type: 'string' },
      },
    });
    const command = { rank, report }[positionals[0] as 'rank' | 'report'];
    if (command === undefined || values['run-dir'] === undefined) throw inputError(USAGE);
    await command(
      {
        runDir: nodePath.resolve(cwd, values['run-dir']),
        root: nodePath.resolve(cwd, values.root ?? '.'),
        ...(values.round === undefined ? {} : { round: values.round }),
        ...(values.select === undefined ? {} : { select: values.select }),
      },
      io,
    );
    return 0;
  } catch (error) {
    const invalid =
      (error as Error).name === 'InputError' ||
      (error as { code?: string }).code?.startsWith('ERR_PARSE');
    io.err((error as Error).message);
    return invalid === true ? 2 : 1;
  }
};
