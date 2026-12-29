export type MakeTarget = { recipe: readonly string[] };

export type Makefile = {
  shell: string | undefined;
  variables: ReadonlyMap<string, string>;
  targets: ReadonlyMap<string, MakeTarget>;
};

export type Inlined = { ok: true; text: string; usedMise: boolean } | { ok: false; reason: string };

const VARIABLE = /^([A-Za-z_][\w]*)\s*[:?]?=\s*(.*?)\s*$/;
const TARGET = /^([A-Za-z0-9][\w.-]*)\s*:(?!=)/;
const MISE_WRAPPER = /^mise\s+exec\s+--$/;
const DOLLAR = '\u0000';

// Reads the parts of a Makefile that matter for inlining: simple variables and the recipe lines of each target.
export const parseMakefile = (text: string): Makefile => {
  const joined = text.replaceAll(/\\\r?\n[ \t]*/g, ' ');
  const lines = joined.split(/\r?\n/);
  const variables = new Map<string, string>();
  const targets = new Map<string, MakeTarget>();
  lines.reduce<string | undefined>((current, line) => {
    if (line.startsWith('\t')) {
      const target = current ? targets.get(current) : undefined;
      if (current && target) targets.set(current, { recipe: [...target.recipe, line.trim()] });
      return current;
    }
    const variable = VARIABLE.exec(line);
    if (variable) {
      variables.set(variable[1], variable[2]);
      return;
    }
    const names = TARGET.exec(line);
    if (names && !line.startsWith('.')) {
      targets.set(names[1], targets.get(names[1]) ?? { recipe: [] });
      return names[1];
    }
    return line.trim() === '' || line.trimStart().startsWith('#') ? current : undefined;
  }, undefined);
  return { shell: variables.get('SHELL'), variables, targets };
};

const BANNER = /^[@+-]*echo\s+["']>>>/;

const expand = (
  text: string,
  variables: ReadonlyMap<string, string>,
  depth = 0,
): { text: string; usedMise: boolean } => {
  const state = { usedMise: false };
  const result = text.replaceAll(/\$[({]([A-Za-z_]\w*)[)}]/g, (whole, name: string) => {
    const value = variables.get(name);
    if (value === undefined || depth > 5) return whole;
    if (MISE_WRAPPER.test(value)) {
      state.usedMise = true;
      return '';
    }
    const inner = expand(value, variables, depth + 1);
    state.usedMise = state.usedMise || inner.usedMise;
    return inner.text;
  });
  return { text: result, usedMise: state.usedMise };
};

const quoteForShell = (command: string): string => `'${command.replaceAll("'", `'\\''`)}'`;

// The recipe of a target as one shell command: make-only syntax is resolved, and `mise exec --` wrappers are dropped.
export const inlineTarget = (makefile: Makefile, target: string): Inlined => {
  const recipe = makefile.targets.get(target)?.recipe ?? [];
  const lines = recipe
    .filter((line) => !BANNER.test(line))
    .map((line) => line.replace(/^[@+-]+/, ''));
  if (lines.length === 0)
    return { ok: false, reason: `target ${target} has no commands to inline` };
  const expanded = expand(lines.join(' && ').replaceAll('$$', DOLLAR), makefile.variables);
  if (/\$[({@<^?*%]|\$\w/.test(expanded.text))
    return { ok: false, reason: `target ${target} uses make-only syntax that cannot be inlined` };
  const command = expanded.text
    .replaceAll(DOLLAR, '$')
    .replaceAll(/[ \t]{2,}/g, ' ')
    .trim();
  if (command.includes('`'))
    return { ok: false, reason: `target ${target} contains a backtick, which cannot be inlined` };
  const needsBash = makefile.shell !== undefined && !/(^|\/)sh$/.test(makefile.shell);
  const text = needsBash
    ? `${makefile.shell?.split('/').pop() ?? 'bash'} -c ${quoteForShell(command)}`
    : command;
  return { ok: true, text, usedMise: expanded.usedMise };
};
