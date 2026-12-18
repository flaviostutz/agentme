// Mechanical checks of a skill package against _core-adr-policy-003, agentme-edr-005 and agentme-edr-017.
// Judgement rules stay with the LLM; this file only counts, matches and compares.
export type SkillFiles = {
  readonly dirName: string;
  readonly skillMd: string;
  readonly testMd: string | undefined;
  readonly files: readonly string[];
  readonly references: readonly { readonly name: string; readonly text: string }[];
};

export type Finding = {
  readonly rule: string;
  readonly severity: 'error' | 'warn';
  readonly message: string;
};

const MAX_SKILL_WORDS = 7000;
const MAX_REFERENCE_WORDS = 4000;
const MAX_DESCRIPTION_CHARS = 1024;
const TARGET_DESCRIPTION_CHARS = 250;
const MAX_BULLET_WORDS = 20;
const MIN_ANTI_PATTERNS = 3;
const MAX_SCENARIOS = 3;
const EXTRACT_THRESHOLD_WORDS = 2600;
const SEMVER = /^\d+\.\d+\.\d+$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const BULLET_SECTIONS = [
  'Required',
  'Optional',
  'Contents',
  'Changes',
  'Halt Conditions',
  'User Interaction',
];

export const countWords = (text: string): number =>
  text.split(/\s+/).filter((w) => w !== '').length;

const f = (rule: string, severity: Finding['severity'], message: string): Finding => ({
  rule,
  severity,
  message,
});

type Frontmatter = { fields: Record<string, string>; meta: Record<string, string>; body: string };

export const parseFrontmatter = (text: string): Frontmatter => {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (m === null) {
    return { fields: {}, meta: {}, body: text };
  }
  const fields: Record<string, string> = {};
  const meta: Record<string, string> = {};
  let current = '';
  for (const line of m[1].split(/\r?\n/)) {
    const nested = /^ {2}([\w-]+):\s*(.*)$/.exec(line);
    const top = /^([\w-]+):\s*(.*)$/.exec(line);
    if (nested !== null && current === 'metadata') {
      meta[nested[1]] = nested[2].replaceAll(/^"|"$/g, '');
    } else if (top === null) {
      fields[current] = `${fields[current] ?? ''} ${line.trim()}`.trim();
    } else {
      current = top[1];
      fields[current] = top[2] === '>' || top[2] === '|' ? '' : top[2].replaceAll(/^"|"$/g, '');
    }
  }
  return { fields, meta, body: m[2] };
};

const headings = (body: string): { level: number; title: string; index: number }[] =>
  [...body.matchAll(/^(#{2,4}) (.+)$/gm)].map((h) => ({
    level: h[1].length,
    title: h[2].trim(),
    index: h.index ?? 0,
  }));

const inOrder = (titles: readonly string[], expected: readonly string[]): boolean => {
  const positions = expected.map((e) => titles.indexOf(e));
  return positions.every((p, i) => p >= 0 && (i === 0 || p > positions[i - 1]));
};

const sectionText = (body: string, hs: ReturnType<typeof headings>, title: string): string => {
  const i = hs.findIndex((h) => h.title === title);
  if (i === -1) {
    return '';
  }
  const next = hs.slice(i + 1).find((h) => h.level <= hs[i].level);
  return body.slice(hs[i].index, next?.index ?? body.length);
};

const frontmatterFindings = (s: SkillFiles, fm: Frontmatter): Finding[] => {
  const out: Finding[] = [];
  if (fm.fields.name !== s.dirName || !/^[a-z0-9-]+$/.test(s.dirName)) {
    out.push(
      f(
        'name',
        'error',
        `name "${fm.fields.name}" must equal the lowercase folder name "${s.dirName}"`,
      ),
    );
  }
  const desc = fm.fields.description ?? '';
  if (desc === '' || desc.length > MAX_DESCRIPTION_CHARS) {
    out.push(
      f(
        'description',
        'error',
        `description must be 1-${MAX_DESCRIPTION_CHARS} chars, has ${desc.length}`,
      ),
    );
  } else if (desc.length > TARGET_DESCRIPTION_CHARS) {
    out.push(
      f(
        'description',
        'warn',
        `description has ${desc.length} chars; aim near ${TARGET_DESCRIPTION_CHARS}`,
      ),
    );
  }
  if (!SEMVER.test(fm.meta.version ?? '')) {
    out.push(f('metadata.version', 'error', 'metadata.version must be MAJOR.MINOR.PATCH'));
  }
  if ((fm.meta.author ?? '') === '') {
    out.push(f('metadata.author', 'error', 'metadata.author is required'));
  }
  if (!ISO_DATE.test(fm.meta.updated ?? '')) {
    out.push(f('metadata.updated', 'error', 'metadata.updated must be YYYY-MM-DD'));
  }
  return out;
};

const structureFindings = (body: string): Finding[] => {
  const hs = headings(body);
  const titles = new Set(hs.map((h) => h.title));
  const overview = headings(sectionText(body, hs, 'Overview')).map((h) => h.title);
  const out: Finding[] = [];
  const checks: [boolean, string, string][] = [
    [
      inOrder(overview, ['Inputs', 'Outputs', 'Halt Conditions']),
      'overview-order',
      'Overview needs Inputs, Outputs, Halt Conditions in order',
    ],
    [
      inOrder(overview, ['Required', 'Optional']),
      'inputs-order',
      'Inputs needs Required then Optional',
    ],
    [
      inOrder(overview, ['Contents', 'Changes']),
      'outputs-order',
      'Outputs needs Contents then Changes',
    ],
  ];
  for (const [ok, rule, message] of checks) {
    if (!ok) {
      out.push(f(rule, 'error', message));
    }
  }
  for (const required of ['Instructions', 'Examples', 'Edge Cases', 'Anti-Patterns']) {
    if (!titles.has(required)) {
      out.push(f('sections', 'error', `missing section "## ${required}"`));
    }
  }
  const anti = (sectionText(body, hs, 'Anti-Patterns').match(/\*\*Mistake:\*\*/g) ?? []).length;
  if (anti < MIN_ANTI_PATTERNS) {
    out.push(
      f('anti-patterns', 'error', `Anti-Patterns needs ${MIN_ANTI_PATTERNS}+ entries, has ${anti}`),
    );
  }
  for (const title of BULLET_SECTIONS) {
    const bullets = sectionText(body, hs, title)
      .split('\n')
      .filter((l) => /^\s*[-*] /.test(l));
    for (const b of bullets.filter((x) => countWords(x) - 1 >= MAX_BULLET_WORDS)) {
      out.push(
        f('bullet-length', 'error', `bullet in "${title}" has 20+ words: ${b.trim().slice(0, 50)}`),
      );
    }
  }
  return out;
};

const contentFindings = (s: SkillFiles, body: string, words: number): Finding[] => {
  const out: Finding[] = [];
  if (words >= MAX_SKILL_WORDS) {
    out.push(
      f(
        'skill-words',
        'error',
        `SKILL.md has ${words} words; the limit is under ${MAX_SKILL_WORDS}`,
      ),
    );
  }
  for (const r of s.references.filter((x) => countWords(x.text) >= MAX_REFERENCE_WORDS)) {
    out.push(
      f(
        'reference-words',
        'error',
        `${r.name} has ${countWords(r.text)} words; limit under ${MAX_REFERENCE_WORDS}`,
      ),
    );
  }
  if (/\p{Extended_Pictographic}/u.test(s.skillMd)) {
    out.push(f('emoji', 'error', 'SKILL.md must not contain emojis'));
  }
  if (/\]\(\//.test(body)) {
    out.push(f('links', 'error', 'links must be relative, found one starting with /'));
  }
  if (!/<\d+ words/.test(body)) {
    out.push(f('word-caps', 'warn', 'no generated-content cap written as "<N words" found'));
  }
  const extracted = s.files.filter((p) => p.startsWith('references/') || p.startsWith('.assets/'));
  if (extracted.length > 0 && words <= EXTRACT_THRESHOLD_WORDS) {
    out.push(
      f(
        'extract-templates',
        'warn',
        `SKILL.md has ${words} words (<= ${EXTRACT_THRESHOLD_WORDS}); keep blocks inline`,
      ),
    );
  }
  return out;
};

const testFindings = (s: SkillFiles, fm: Frontmatter): Finding[] => {
  if (s.testMd === undefined) {
    return [f('test-file', 'error', 'SKILL.test.md is missing')];
  }
  const out: Finding[] = [];
  const tfm = parseFrontmatter(s.testMd);
  const scenarios = s.testMd.split(/^### Scenario /m).slice(1);
  if (scenarios.length < 2 || scenarios.length > MAX_SCENARIOS) {
    out.push(
      f(
        'test-scenarios',
        scenarios.length < 2 ? 'error' : 'warn',
        `SKILL.test.md has ${scenarios.length} scenarios; use 2-${MAX_SCENARIOS}`,
      ),
    );
  }
  for (const [i, sc] of scenarios.entries()) {
    if ((sc.match(/^- \[ \]/gm) ?? []).length < 2) {
      out.push(f('test-assertions', 'error', `scenario ${i + 1} needs at least 2 assertions`));
    }
  }
  if (tfm.fields['skill-version'] !== fm.meta.version) {
    out.push(
      f(
        'test-version',
        'error',
        `skill-version "${tfm.fields['skill-version']}" must equal metadata.version "${fm.meta.version}"`,
      ),
    );
  }
  return out;
};

export const lintSkill = (s: SkillFiles): Finding[] => {
  const fm = parseFrontmatter(s.skillMd);
  const words = countWords(s.skillMd);
  const makefiles =
    s.files.some((p) => p.startsWith('scripts/')) &&
    !(s.files.includes('Makefile') && s.files.includes('scripts/Makefile'))
      ? [f('makefile', 'error', 'a skill with scripts/ needs Makefile and scripts/Makefile')]
      : [];
  return [
    ...frontmatterFindings(s, fm),
    ...structureFindings(fm.body),
    ...contentFindings(s, fm.body, words),
    ...testFindings(s, fm),
    ...makefiles,
  ];
};
