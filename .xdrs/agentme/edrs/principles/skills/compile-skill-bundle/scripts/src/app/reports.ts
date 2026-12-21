import type { Finding } from './check';
import type { CompileResult } from './compile';
import type { Plan } from './plan';
import type { Report } from './report';
import type { StatusResult } from './status';
import type { SkillSuggestion } from './suggest-metadata';
import type { VerifyResult } from './verify';

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

const planSections = (plan: Plan): Report['sections'] => [
  { heading: 'Blockers', lines: plan.blockers },
  { heading: 'Warnings', lines: plan.warnings },
  {
    heading: 'Skills',
    columns: ['skill', 'role', 'version', 'path'],
    rows: plan.skills.map((skill) => [
      skill.name,
      skill.role,
      skill.version,
      skill.dir.replace(`${plan.repoRoot}/`, ''),
    ]),
  },
  {
    heading: 'Binary dependencies',
    columns: ['command', 'minimum version'],
    rows: plan.binaryDeps.map((dep) => [dep.command, dep.minVersion ?? 'any']),
  },
  {
    heading: 'Files',
    columns: ['target', 'source', 'role', 'edits'],
    rows: plan.files.map((file) => [
      file.target,
      file.sourceRel,
      file.role,
      String(file.edits.length),
    ]),
  },
  {
    heading: 'External references kept as text',
    columns: ['from', 'text', 'href'],
    rows: plan.external.map((ref) => [ref.from, ref.text, ref.href]),
  },
  {
    heading: 'Excluded source files',
    columns: ['source', 'reason'],
    rows: plan.excluded.map((item) => [item.source, item.reason]),
  },
];

export const statusOf = (failed: boolean, attention: boolean): Report['status'] => {
  if (failed) return 'failed';
  return attention ? 'attention' : 'ok';
};

export const planReport = (plan: Plan): Report => ({
  command: 'plan',
  title: `Plan: ${plan.primary.name}`,
  status: statusOf(plan.blockers.length > 0, plan.warnings.length > 0),
  summary: [
    `${count(plan.skills.length, 'skill')}, ${count(plan.files.length, 'file')} planned, ${count(plan.excluded.length, 'source file')} excluded`,
    `${count(plan.blockers.length, 'blocker')}, ${count(plan.warnings.length, 'warning')}`,
  ],
  sections: planSections(plan),
});

export const compileReport = (result: CompileResult): Report => {
  const base = planReport(result.plan);
  if (result.plan.blockers.length > 0) {
    return {
      ...base,
      command: 'compile',
      title: `Compile blocked: ${result.plan.primary.name}`,
      summary: ['Nothing was written: fix the blockers and compile again', ...base.summary],
    };
  }
  return {
    command: 'compile',
    title: `Compiled: ${result.plan.primary.name}`,
    status: result.plan.warnings.length > 0 ? 'attention' : 'ok',
    summary: [
      `bundle: ${result.bundleDir}`,
      `zip: ${result.zipFile}`,
      `${count(result.written.length, 'file')} written, ${result.unchanged.length} unchanged, ${result.removed.length} removed`,
      `${count(result.changedSources.length, 'source')} changed since the previous compile`,
    ],
    sections: [
      { heading: 'Warnings', lines: result.plan.warnings },
      { heading: 'Changed sources', lines: result.changedSources },
      { heading: 'Removed stale files', lines: result.removed },
      {
        heading: 'Binary dependencies',
        columns: ['command', 'minimum version'],
        rows: result.plan.binaryDeps.map((dep) => [dep.command, dep.minVersion ?? 'any']),
      },
      {
        heading: 'Files',
        columns: ['target', 'source', 'edits'],
        rows: result.plan.files.map((file) => [
          file.target,
          file.sourceRel,
          String(file.edits.length),
        ]),
      },
    ],
  };
};

export const verifyReport = (result: VerifyResult, name: string): Report => {
  const failed = result.checks.filter((check) => check.status === 'fail');
  return {
    command: 'verify',
    title: `Verify: ${name}`,
    status: statusOf(
      failed.length > 0,
      result.checks.some((check) => check.status === 'skipped'),
    ),
    summary: [
      `${result.checks.filter((check) => check.status === 'pass').length} passed, ${failed.length} failed, ${result.checks.filter((check) => check.status === 'skipped').length} skipped`,
      ...(result.skillDiff
        ? [`review the only LLM check, the SKILL.md diff: ${result.skillDiff}`]
        : []),
    ],
    sections: [
      {
        heading: 'Failed checks',
        columns: ['check', 'detail'],
        rows: failed.map((check) => [check.name, check.detail]),
      },
      {
        heading: 'All checks',
        columns: ['check', 'status', 'detail'],
        rows: result.checks.map((check) => [check.name, check.status, check.detail]),
      },
    ],
  };
};

export const statusReport = (result: StatusResult, name: string): Report => ({
  command: 'status',
  title: `Status: ${name}`,
  status: result.upToDate ? 'ok' : 'attention',
  summary: [
    result.upToDate ? 'bundle matches its sources' : 'bundle needs a recompile or a review',
    `compiled at ${result.compiledCommit.slice(0, 12)}, repository HEAD is ${result.headCommit.slice(0, 12)}`,
  ],
  sections: [
    {
      heading: 'Sources changed since compile',
      columns: ['source', 'target', 'reason'],
      rows: result.changedSources.map((item) => [item.source, item.target, item.reason]),
    },
    { heading: 'Bundle files edited after compile', lines: result.tamperedTargets },
    {
      heading: 'Bundled sources changed in git since the compiled commit',
      lines: result.gitChanged,
    },
  ],
});

export const checkReport = (skills: number, findings: readonly Finding[]): Report => ({
  command: 'check',
  title: 'Skill dependency check',
  status: findings.length > 0 ? 'failed' : 'ok',
  summary: [`${count(skills, 'skill')} checked, ${count(findings.length, 'finding')}`],
  sections: [
    {
      heading: 'Findings',
      columns: ['skill', 'file', 'message'],
      rows: findings.map((item) => [item.skill, item.file, item.message]),
    },
  ],
});

export const suggestReport = (suggestions: readonly SkillSuggestion[]): Report => {
  const withHints = suggestions.filter(
    (item) =>
      item.depsSkills.length +
        item.depsScripts.length +
        item.depsRes.length +
        item.binaryCandidates.length >
        0 || item.manager !== undefined,
  );
  const rowsFor = (
    pick: (item: SkillSuggestion) => readonly string[],
  ): readonly (readonly string[])[] =>
    suggestions
      .filter((item) => pick(item).length > 0)
      .map((item) => [item.skillFile, pick(item).join(', ')]);
  return {
    command: 'suggest-metadata',
    title: 'Dependency metadata suggestions',
    status: 'ok',
    summary: [
      `${count(suggestions.length, 'skill')} scanned, ${count(withHints.length, 'skill')} with suggestions`,
      'nothing is written: review each value and edit the SKILL.md frontmatter by hand',
    ],
    sections: [
      {
        heading: 'Instruction links to other skills (deps-skills)',
        columns: ['skill', 'SKILL.md files'],
        rows: rowsFor((item) => item.depsSkills),
      },
      {
        heading: 'Script libraries imported from other skills (deps-scripts)',
        columns: ['skill', 'index files'],
        rows: rowsFor((item) => item.depsScripts),
      },
      {
        heading: 'Instruction links to other files (deps-res)',
        columns: ['skill', 'files'],
        rows: rowsFor((item) => item.depsRes),
      },
      {
        heading: 'Script package manager from the lockfile (deps-bin)',
        columns: ['skill', 'manager'],
        rows: suggestions
          .filter((item) => item.manager !== undefined)
          .map((item) => [item.skillFile, item.manager ?? '']),
      },
      {
        heading: 'Commands found in shell blocks (review, add to deps-bin)',
        columns: ['skill', 'commands'],
        rows: rowsFor((item) => item.binaryCandidates),
      },
    ],
  };
};
