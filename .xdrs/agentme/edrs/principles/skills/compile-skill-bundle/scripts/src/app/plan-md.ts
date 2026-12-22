import path from 'node:path';

import type { Edit } from './edits';
import { scanMarkdown } from './md-refs';
import type { MdLink } from './md-refs';
import { processMakeMentions } from './plan-make';
import { type Ctx, type Pending, includeFile, isInside, rel, skillAt } from './plan-context';

type Outcome =
  | { kind: 'rewrite'; name: string }
  | { kind: 'text'; reason: string; external: boolean }
  | { kind: 'ignore' };

const SCHEME = /^([a-z][a-z0-9+.-]*:|\/\/|#|\/)/i;

export const parseHref = (href: string): { path: string; fragment: string } | undefined => {
  if (SCHEME.test(href)) return undefined;
  const hash = href.indexOf('#');
  const raw = hash === -1 ? href : href.slice(0, hash);
  if (raw === '') return undefined;
  const clean = raw.split('?')[0];
  const decoded = ((): string => {
    try {
      return decodeURIComponent(clean);
    } catch {
      return clean;
    }
  })();
  return { path: decoded, fragment: hash === -1 ? '' : href.slice(hash) };
};

const ownerHasSkill = (ctx: Ctx, file: string): string | undefined => {
  const walk = (dir: string): string | undefined => {
    if (!isInside(ctx.repoRoot, dir) || dir === ctx.repoRoot) return undefined;
    return ctx.deps.fs.kind(path.join(dir, 'SKILL.md')) === 'file' ? dir : walk(path.dirname(dir));
  };
  return walk(path.dirname(file));
};

// Where a reference sits, which decides what an undeclared target means (agentme-edr-006 rule 02).
type Scope = 'instructions' | 'authoring' | 'file' | 'mention';

const isDeclaredRes = (ctx: Ctx, md: Pending, target: string): boolean =>
  skillAt(ctx, md.source)?.resDeps.includes(target) ?? false;

// Outcome of a link or mention that targets a file of another skill.
const foreignSkillOutcome = (ctx: Ctx, md: Pending, target: string, scope: Scope): Outcome => {
  const where = `${rel(ctx, md.source)} -> ${rel(ctx, target)}`;
  const isSkillFile = path.basename(target) === 'SKILL.md';
  if (isSkillFile && skillAt(ctx, target)) {
    const included = includeFile(ctx, target, md.source);
    return included ? { kind: 'rewrite', name: included.target } : { kind: 'ignore' };
  }
  const index = ctx.pending.get(target);
  if (scope === 'mention' && index?.role === 'script-dep')
    return { kind: 'rewrite', name: index.target };
  if (scope === 'instructions') {
    ctx.blockers.push(
      isSkillFile
        ? `${where}: link in Instructions to a skill that is not listed in deps-skills`
        : `${where}: references a file of another skill; only its SKILL.md or index.ts may be referenced (agentme-edr-006 rule 03)`,
    );
    return { kind: 'ignore' };
  }
  if (scope === 'mention') return { kind: 'ignore' };
  return {
    kind: 'text',
    reason: 'authoring link to another skill stays plain text',
    external: true,
  };
};

// Decides what happens to a reference from `md` to an existing file (agentme-edr-006 rules 02, 03 and 06).
const outcomeFor = (ctx: Ctx, md: Pending, target: string, scope: Scope): Outcome => {
  const where = `${rel(ctx, md.source)} -> ${rel(ctx, target)}`;
  const isLink = scope !== 'mention';
  const targetSkillDir = ownerHasSkill(ctx, target);
  if (targetSkillDir === md.ownerRoot) {
    const included = includeFile(ctx, target, md.source);
    return included
      ? { kind: 'rewrite', name: included.target }
      : { kind: 'text', reason: 'target is excluded from the bundle', external: false };
  }
  if (isLink && isDeclaredRes(ctx, md, target)) {
    const included = includeFile(ctx, target, md.source);
    return included ? { kind: 'rewrite', name: included.target } : { kind: 'ignore' };
  }
  if (targetSkillDir) return foreignSkillOutcome(ctx, md, target, scope);
  if (!isLink) {
    const known = ctx.pending.get(target);
    return known ? { kind: 'rewrite', name: known.target } : { kind: 'ignore' };
  }
  if (scope === 'instructions') {
    ctx.blockers.push(
      `${where}: link in Instructions to a resource that is not listed in deps-res`,
    );
    return { kind: 'ignore' };
  }
  if (scope === 'file')
    ctx.warnings.push(`${where}: linked resource is not declared in deps-res, kept as plain text`);
  return { kind: 'text', reason: 'authoring reference kept as plain text', external: true };
};

const linkEdit = (link: MdLink, outcome: Outcome, fragment: string): Edit | undefined => {
  if (outcome.kind === 'rewrite') {
    return {
      start: link.hrefStart,
      end: link.hrefEnd,
      after: `${outcome.name}${fragment}`,
      kind: 'link',
      comment: 'link target renamed to the flat file name',
    };
  }
  if (outcome.kind === 'text') {
    return {
      start: link.start,
      end: link.end,
      after: link.text || link.href,
      kind: 'link-to-text',
      comment: outcome.reason,
    };
  }
  return undefined;
};

// Links inside the replaced Pre-flight step are not followed: the generated Pre-flight takes its place.
const preflightRange = (ctx: Ctx, md: Pending): { start: number; end: number } | undefined =>
  md.kind === 'skill' ? skillAt(ctx, md.source)?.preflight : undefined;

const inRange = (range: { start: number; end: number } | undefined, offset: number): boolean =>
  range !== undefined && offset >= range.start && offset < range.end;

const scopeOf = (md: Pending, link: MdLink): Scope => {
  if (md.kind !== 'skill') return 'file';
  return link.inInstructions ? 'instructions' : 'authoring';
};

const processLinks = (ctx: Ctx, md: Pending, text: string): void => {
  const dir = path.dirname(md.source);
  const skipped = preflightRange(ctx, md);
  for (const link of scanMarkdown(text).links) {
    if (inRange(skipped, link.start)) continue;
    const parsed = parseHref(link.href);
    if (!parsed) continue;
    const target = path.resolve(dir, parsed.path);
    const kind = ctx.deps.fs.kind(target);
    const outcome: Outcome = ((): Outcome => {
      if (md.role === 'policy')
        return {
          kind: 'text',
          reason: 'links inside an embedded policy are not followed',
          external: false,
        };
      if (kind === 'missing') {
        ctx.blockers.push(`${rel(ctx, md.source)}: broken link ${link.href}`);
        return { kind: 'ignore' };
      }
      if (kind === 'dir')
        return { kind: 'text', reason: 'link to a folder is not bundled', external: false };
      return outcomeFor(ctx, md, target, scopeOf(md, link));
    })();
    if (outcome.kind === 'text' && outcome.external)
      ctx.external.push({ from: rel(ctx, md.source), text: link.text, href: link.href });
    const edit = linkEdit(link, outcome, parsed.fragment);
    if (edit) md.edits.push(edit);
    // A label that repeats the path shows the old name, so it follows the target.
    if (outcome.kind === 'rewrite' && link.text === link.href) {
      const labelStart = text.indexOf('[', link.start) + 1;
      md.edits.push({
        start: labelStart,
        end: labelStart + link.text.length,
        after: `${outcome.name}${parsed.fragment}`,
        kind: 'link',
        comment: 'link label renamed to the flat file name',
      });
    }
  }
};

// A script given to an interpreter without `<skill-dir>/` is relative to the skill folder; the bundle folder takes its place.
const runsFromHere = (text: string, mention: { start: number; prefix: string }): boolean =>
  mention.prefix === '' &&
  /\b(?:tsx(?:@[\w.]+)?|node|python3?)[ \t]+$/.test(
    text.slice(Math.max(0, mention.start - 40), mention.start),
  );

const processMentions = (ctx: Ctx, md: Pending, text: string): void => {
  if (md.role === 'policy') return;
  const dir = path.dirname(md.source);
  const skipped = preflightRange(ctx, md);
  for (const mention of scanMarkdown(text).mentions) {
    if (inRange(skipped, mention.start)) continue;
    const base = mention.path.startsWith('../') || mention.prefix === './' ? dir : md.ownerRoot;
    const target = path.resolve(base, mention.path);
    if (ctx.deps.fs.kind(target) !== 'file') continue;
    const outcome = outcomeFor(ctx, md, target, 'mention');
    if (outcome.kind === 'rewrite') {
      md.edits.push({
        start: mention.start + mention.prefix.length,
        end: mention.end,
        after: `${runsFromHere(text, mention) ? '<skill-dir>/' : ''}${outcome.name}`,
        kind: 'path-mention',
        comment: 'file path renamed to the flat file name',
      });
    } else if (outcome.kind === 'text') {
      ctx.warnings.push(
        `${rel(ctx, md.source)} line ${mention.line}: ${mention.path} is excluded from the bundle but still mentioned`,
      );
    }
  }
};

// `<skill-dir>/scripts/src/adapters/cli/<action>.ts` becomes `<skill-dir>/<skill>_scripts_src_adapters_cli_<action>.ts`:
// the flat prefix is taken from a real file of that folder with the same extension.
const processTemplates = (ctx: Ctx, md: Pending, text: string): void => {
  if (md.role === 'policy') return;
  const dir = path.dirname(md.source);
  const skipped = preflightRange(ctx, md);
  for (const template of scanMarkdown(text).templates) {
    if (inRange(skipped, template.start)) continue;
    const base = template.dir.startsWith('../') || template.prefix === './' ? dir : md.ownerRoot;
    const folder = path.resolve(base, template.dir);
    if (ctx.deps.fs.kind(folder) !== 'dir') continue;
    const sibling = ctx.deps.fs
      .listFiles(folder)
      .filter((file) => path.dirname(file) === folder && file.endsWith(template.ext))
      .map((file) => ({ file, included: includeFile(ctx, file, md.source) }))
      .find((candidate) => candidate.included?.target.endsWith(path.basename(candidate.file)));
    if (!sibling?.included) continue;
    const prefix = sibling.included.target.slice(
      0,
      sibling.included.target.length - path.basename(sibling.file).length,
    );
    const start = template.start + template.prefix.length;
    md.edits.push({
      start,
      end: start + template.dir.length,
      after: prefix,
      kind: 'path-mention',
      comment: 'file path renamed to the flat file name',
    });
  }
};

// The bundle has no `scripts` folder: the commands live next to SKILL.md.
const processScriptsFolder = (
  md: Pending,
  text: string,
  skipped: { start: number; end: number } | undefined,
): void => {
  for (const match of text.matchAll(/the skill's `scripts` folder/g)) {
    if (inRange(skipped, match.index)) continue;
    md.edits.push({
      start: match.index,
      end: match.index + match[0].length,
      after: 'this bundle folder',
      kind: 'path-mention',
      comment: 'the bundle has no scripts folder',
    });
  }
};

// `uvx --from <skill-dir>/scripts` becomes `<skill-dir>` because the flat bundle keeps its pyproject at the root.
const processUvx = (
  md: Pending,
  text: string,
  skipped: { start: number; end: number } | undefined,
): void => {
  for (const match of text.matchAll(/(--from\s+\S*?)(\/scripts)\/?(?=[\s"'`]|$)/g)) {
    if (inRange(skipped, match.index)) continue;
    const start = match.index + match[1].length;
    md.edits.push({
      start,
      end: start + match[2].length,
      after: '',
      kind: 'path-mention',
      comment: 'the pyproject.toml of the bundle is at the folder root',
    });
  }
};

export const processMarkdown = (ctx: Ctx, md: Pending, pythonBundle: boolean): void => {
  const text = md.text ?? '';
  processLinks(ctx, md, text);
  processMentions(ctx, md, text);
  processTemplates(ctx, md, text);
  processMakeMentions(ctx, md, text, preflightRange(ctx, md));
  if (md.role !== 'policy') processScriptsFolder(md, text, preflightRange(ctx, md));
  if (pythonBundle && md.role !== 'policy') processUvx(md, text, preflightRange(ctx, md));
};
