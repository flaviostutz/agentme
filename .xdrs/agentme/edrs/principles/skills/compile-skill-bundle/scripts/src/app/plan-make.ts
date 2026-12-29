import path from 'node:path';

import type { MdMakeMention } from './md-refs';
import { scanMarkdown } from './md-refs';
import { inlineTarget, parseMakefile } from './makefile';
import type { Makefile } from './makefile';
import { type Ctx, type Pending, includeFile, rel } from './plan-context';

type Range = { start: number; end: number } | undefined;

const MAKEFILE = 'Makefile';

// "`make` and `mise` only for " before a mention: a requirement that disappears together with the command.
const REQUIREMENT = /[;,]?[ \t]*`make`(?:,? and `mise`)? only for[ \t]+`?$/;

const PATH_TOKEN = /(?<![\w./:@=-])((?:\.\/)?[\w.-]+(?:\/[\w.-]+)+)/g;

type Found = { dir: string; makefile: Makefile };

const readMakefile = (ctx: Ctx, dir: string): Makefile | undefined => {
  const file = path.join(dir, MAKEFILE);
  return ctx.deps.fs.kind(file) === 'file' ? parseMakefile(ctx.deps.fs.readText(file)) : undefined;
};

// The Makefile whose target a mention names: the one `-C` points to, else the owning skill's, else the only bundled skill that defines it.
const findMakefile = (ctx: Ctx, md: Pending, make: MdMakeMention): Found | undefined => {
  const withTarget = (dir: string): Found | undefined => {
    const makefile = readMakefile(ctx, dir);
    return makefile?.targets.has(make.target) ? { dir, makefile } : undefined;
  };
  if (make.dir !== undefined && make.dir !== '<skill-dir>')
    return (
      withTarget(path.resolve(ctx.repoRoot, make.dir)) ??
      withTarget(path.resolve(md.ownerRoot, make.dir))
    );
  const own = withTarget(md.ownerRoot);
  if (own) return own;
  const others = ctx.skills.flatMap((skill) => withTarget(skill.dir) ?? []);
  return others.length === 1 ? others[0] : undefined;
};

// Files named in the command that the bundle carries are written as `<skill-dir>/<flat name>`.
const withBundledPaths = (ctx: Ctx, md: Pending, found: Found, command: string): string =>
  found.dir !== md.ownerRoot
    ? command
    : command.replaceAll(PATH_TOKEN, (token: string) => {
        const file = path.resolve(found.dir, token);
        if (ctx.deps.fs.kind(file) !== 'file') return token;
        const included = includeFile(ctx, file, md.source);
        return included ? `<skill-dir>/${included.target}` : token;
      });

const replacement = (make: MdMakeMention, command: string): string => {
  const escaped = make.inTable ? command.replaceAll('|', '\\|') : command;
  return make.context === 'prose' ? `\`${escaped}\`` : escaped;
};

// `make [-C <skill-dir>] <target>` becomes the command of the target, so the bundle needs neither make nor the Makefile.
export const processMakeMentions = (ctx: Ctx, md: Pending, text: string, skipped: Range): void => {
  if (md.role === 'policy') return;
  for (const make of scanMarkdown(text).makes) {
    if (skipped && make.start >= skipped.start && make.start < skipped.end) continue;
    const found = findMakefile(ctx, md, make);
    if (!found) continue;
    const inlined = inlineTarget(found.makefile, make.target);
    if (!inlined.ok) {
      ctx.make.unresolved += 1;
      ctx.warnings.push(
        `${rel(ctx, md.source)} line ${text.slice(0, make.start).split('\n').length}: make ${make.target} stays as written (${inlined.reason}), so the bundle still needs make`,
      );
      continue;
    }
    ctx.make.inlined += 1;
    ctx.make.usedMise = ctx.make.usedMise || inlined.usedMise;
    const closing = make.context === 'span' && text[make.end] === '`' ? 1 : 0;
    const requirement = REQUIREMENT.exec(text.slice(make.lineStart, make.start));
    if (requirement) {
      md.edits.push({
        start: make.lineStart + requirement.index,
        end: make.end + closing,
        after: '',
        kind: 'makefile-inline',
        comment: `requirement of make removed: the bundle runs ${make.target} inline`,
      });
      continue;
    }
    md.edits.push({
      start: make.start,
      end: make.end,
      after: replacement(make, withBundledPaths(ctx, md, found, inlined.text)),
      kind: 'makefile-inline',
      comment: `make ${make.target} replaced by the command of its Makefile target`,
    });
  }
};
