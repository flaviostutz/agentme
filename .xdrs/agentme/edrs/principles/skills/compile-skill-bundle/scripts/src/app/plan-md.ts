import path from 'node:path';

import type { Edit } from './edits';
import { scanMarkdown } from './md-refs';
import type { MdLink } from './md-refs';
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

// Decides what happens to a reference from `md` to an existing file (agentme-edr-006 rules 03 and 06).
const outcomeFor = (
  ctx: Ctx,
  md: Pending,
  target: string,
  inReferences: boolean,
  isLink: boolean,
): Outcome => {
  const where = `${rel(ctx, md.source)} -> ${rel(ctx, target)}`;
  const targetSkillDir = ownerHasSkill(ctx, target);
  const isSkillFile = path.basename(target) === 'SKILL.md';
  if (targetSkillDir === md.ownerRoot) {
    const included = includeFile(ctx, target, md.source);
    return included
      ? { kind: 'rewrite', name: included.target }
      : { kind: 'text', reason: 'target is excluded from the bundle', external: false };
  }
  if (targetSkillDir) {
    const known = skillAt(ctx, target);
    if (isSkillFile && known) {
      const included = includeFile(ctx, target, md.source);
      return included ? { kind: 'rewrite', name: included.target } : { kind: 'ignore' };
    }
    const index = ctx.pending.get(target);
    if (!isLink && index?.role === 'script-dep') return { kind: 'rewrite', name: index.target };
    ctx.blockers.push(
      isSkillFile
        ? `${where}: link to a skill that is not listed in skill-deps`
        : `${where}: references a file of another skill; only its SKILL.md or index.ts may be referenced (agentme-edr-006 rule 03)`,
    );
    return { kind: 'ignore' };
  }
  if (!isLink) {
    const known = ctx.pending.get(target);
    return known ? { kind: 'rewrite', name: known.target } : { kind: 'ignore' };
  }
  if (inReferences || path.extname(target) !== '.md')
    return { kind: 'text', reason: 'external reference kept as plain text', external: true };
  const included = includeFile(ctx, target, md.source);
  return included ? { kind: 'rewrite', name: included.target } : { kind: 'ignore' };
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

const processLinks = (ctx: Ctx, md: Pending, text: string): void => {
  const dir = path.dirname(md.source);
  for (const link of scanMarkdown(text).links) {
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
      return outcomeFor(ctx, md, target, link.inReferences, true);
    })();
    if (outcome.kind === 'text' && outcome.external)
      ctx.external.push({ from: rel(ctx, md.source), text: link.text, href: link.href });
    const edit = linkEdit(link, outcome, parsed.fragment);
    if (edit) md.edits.push(edit);
  }
};

const processMentions = (ctx: Ctx, md: Pending, text: string): void => {
  if (md.role === 'policy') return;
  const dir = path.dirname(md.source);
  for (const mention of scanMarkdown(text).mentions) {
    const base = mention.path.startsWith('../') || mention.prefix === './' ? dir : md.ownerRoot;
    const target = path.resolve(base, mention.path);
    if (ctx.deps.fs.kind(target) !== 'file') continue;
    const outcome = outcomeFor(ctx, md, target, false, false);
    if (outcome.kind === 'rewrite') {
      md.edits.push({
        start: mention.start + mention.prefix.length,
        end: mention.end,
        after: outcome.name,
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

// `uvx --from <skill-dir>/scripts` becomes `<skill-dir>` because the flat bundle keeps its pyproject at the root.
const processUvx = (md: Pending, text: string): void => {
  for (const match of text.matchAll(/(--from\s+\S*?)(\/scripts)\/?(?=[\s"'`]|$)/g)) {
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
  if (pythonBundle && md.role !== 'policy') processUvx(md, text);
};
