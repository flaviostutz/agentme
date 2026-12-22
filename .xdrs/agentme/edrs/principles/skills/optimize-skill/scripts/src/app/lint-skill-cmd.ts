import { usageError } from '../shared/errors';

import { parseArgs, printHelpIfRequested } from './args';
import type { Deps } from './ports';
import { lintSkill } from './skill-lint';

const USAGE = 'lint-skill --skill-dir <dir>';

// Resolves "." and ".." against the working directory so the folder name is always the real one.
export const resolveDir = (dir: string, cwd: string): string => {
  const segments = (dir.startsWith('/') ? dir : `${cwd}/${dir}`).split('/');
  const out = segments.reduce<string[]>((acc, seg) => {
    if (seg === '..') {
      return acc.slice(0, -1);
    }
    return seg === '' || seg === '.' ? acc : [...acc, seg];
  }, []);
  return `/${out.join('/')}`;
};

export const runLintSkill = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'lint-skill --skill-dir .xdrs/agentme/edrs/principles/skills/optimize-skill',
    )
  ) {
    return 0;
  }
  const given = parseArgs(argv, ['skill-dir'], USAGE)['skill-dir'];
  const dir = given === undefined || given === 'true' ? undefined : resolveDir(given, deps.cwd);
  if (dir === undefined || !(await deps.fs.exists(`${dir}/SKILL.md`))) {
    throw usageError(`--skill-dir must be a folder containing SKILL.md. Usage: ${USAGE}`);
  }
  const files = await deps.fs.listFiles(dir);
  const references = await Promise.all(
    files
      .filter((p) => p.startsWith('references/') && p.endsWith('.md'))
      .map(async (name) => ({ name, text: await deps.fs.readText(`${dir}/${name}`) })),
  );
  const testPath = `${dir}/SKILL.test.md`;
  const findings = lintSkill({
    dirName: dir.split('/').at(-1) ?? dir,
    skillMd: await deps.fs.readText(`${dir}/SKILL.md`),
    testMd: (await deps.fs.exists(testPath)) ? await deps.fs.readText(testPath) : undefined,
    files,
    references,
  });
  deps.output.out(
    `${JSON.stringify({ findings, errors: findings.filter((x) => x.severity === 'error').length }, null, 2)}\n`,
  );
  return findings.some((x) => x.severity === 'error') ? 1 : 0;
};
