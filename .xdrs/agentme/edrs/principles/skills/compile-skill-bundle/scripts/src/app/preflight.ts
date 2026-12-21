import type { BinaryDep } from './binary-deps';

export type PreflightInput = {
  skillName: string;
  sourcePath: string;
  binaries: readonly BinaryDep[];
  typescript: boolean;
};

const row = (dep: BinaryDep): string =>
  `   | \`${dep.command}\` | \`command -v ${dep.command}\` | ${dep.minVersion ? `>= ${dep.minVersion}` : 'any'} | \`${dep.pkg}\` |`;

// Generated section placed right after the frontmatter (agentme-edr-006 rule 08). Prose with exact commands, not a script.
export const renderPreflight = (input: PreflightInput): string => {
  const table = [
    '   | Command | Check | Minimum version | Install package |',
    '   | --- | --- | --- | --- |',
    ...input.binaries.map((dep) => row(dep)),
  ].join('\n');
  const steps = [
    `1. Check the required commands. Every command must be found and, when a minimum version is listed, the first version number printed by \`<command> --version\` must be at least that version:\n\n${table}`,
    '2. For each missing or too old command, ask the user once what to do, with these options: (a) install it with mise: `mise use -g <install package>`; (b) install it with Homebrew: `brew install <install package>`; (c) the user installs it. Run an install command only after the user chose it, then repeat step 1. When the user picks (c) or declines, stop.',
    ...(input.typescript
      ? [
          '3. When `<skill-dir>/node_modules` does not exist, ask the user to confirm, then run `npm ci --prefix <skill-dir>`. When the install fails, stop.',
        ]
      : []),
    `${input.typescript ? '4' : '3'}. Stop the whole skill, running nothing else, while any check above still fails.`,
  ];
  return [
    '',
    '## Pre-flight (compiled bundle)',
    '',
    `This folder is a flat, self-contained bundle of the skill \`${input.skillName}\`, compiled from \`${input.sourcePath}\`: every file sits next to this \`SKILL.md\` and \`<skill-dir>\` below is this folder. Run these steps in order before any other step of this skill, and stop at the first one that fails.`,
    '',
    steps.join('\n\n'),
    '',
  ].join('\n');
};
