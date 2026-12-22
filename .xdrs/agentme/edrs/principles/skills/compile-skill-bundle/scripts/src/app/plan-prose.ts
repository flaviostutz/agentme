import { type Ctx, skillAt } from './plan-context';

type Rule = { pattern: RegExp; after: string; npmOnly: boolean };

// Wording of the source skills that names declarations or tools the bundle no longer has (agentme-edr-006 rule 02, 08).
const RULES: readonly Rule[] = [
  {
    pattern: /(?:declared|listed) in `deps-(?:scripts|skills|res)`/g,
    after: 'bundled in this folder',
    npmOnly: false,
  },
  {
    pattern: /(?:declared|listed) in `deps-bin`/g,
    after: 'checked by the Pre-flight',
    npmOnly: false,
  },
  { pattern: /`pnpm` 10\+/g, after: '`npm`', npmOnly: true },
  { pattern: /installed with `pnpm`/g, after: 'installed with `npm ci`', npmOnly: true },
];

const frontmatterEnd = (text: string): number => {
  const match = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return match ? match[0].length : 0;
};

// Rewrites that need to know the bundle kind, so they run after every file is planned.
export const processProse = (ctx: Ctx, npmBundle: boolean): void => {
  for (const md of ctx.pending.values()) {
    if ((md.kind !== 'skill' && md.kind !== 'markdown') || md.role === 'policy') continue;
    const text = md.text ?? '';
    const preflight = skillAt(ctx, md.source)?.preflight;
    const from = frontmatterEnd(text);
    for (const rule of RULES) {
      if (rule.npmOnly && !npmBundle) continue;
      for (const match of text.matchAll(rule.pattern)) {
        const inPreflight =
          preflight !== undefined &&
          md.kind === 'skill' &&
          match.index >= preflight.start &&
          match.index < preflight.end;
        if (match.index < from || inPreflight) continue;
        md.edits.push({
          start: match.index,
          end: match.index + match[0].length,
          after: rule.after,
          kind: 'prose',
          comment: 'wording that names a declaration or tool the bundle no longer has',
        });
      }
    }
  }
};
