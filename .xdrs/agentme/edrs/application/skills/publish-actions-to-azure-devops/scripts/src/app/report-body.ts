// Cuts the section of one action out of actions.md, so the work item carries the same body the
// plan shows: estimate, steps, affected elements, analysis, prepared data and related findings.
// actions.md is already redacted by the plan skill; the payload still checks the text for leaks.
import type { Action } from '../shared/skill-commons';

const HEADING = /^### \S+ (\d+) - (.*)$/u;
const FENCE = /^\s*```/u;
const LINK = /\[((?:[^\]\\]|\\.)*)\]\(([^)\s]*)\)/gu;

const plain = (text: string): string => text.replaceAll('\\', '').trim();

// A link that leaves the repository (a path, an anchor) means nothing in Azure DevOps: only the label stays.
const reachable = (markdown: string): string =>
  markdown.replaceAll(LINK, (whole, label: string, url: string) =>
    /^https?:\/\//iu.test(url) ? whole : label,
  );

// The lines of the action at `position` (1-based), without its heading; undefined when the
// heading of that position does not carry the title of the action.
export const sectionOf = (
  report: string,
  position: number,
  action: Pick<Action, 'title'>,
): string | undefined => {
  const lines = report.split('\n');
  let inFence = false;
  let start = -1;
  let end = lines.length;
  for (const [index, line] of lines.entries()) {
    if (FENCE.test(line)) inFence = !inFence;
    if (inFence) continue;
    if (start === -1) {
      const match = HEADING.exec(line);
      if (match?.[1] === String(position) && plain(match[2] ?? '') === plain(action.title)) {
        start = index + 1;
      }
    } else if (/^#{1,3} /u.test(line)) {
      end = index;
      break;
    }
  }
  if (start === -1) return undefined;
  const body = reachable(lines.slice(start, end).join('\n')).trim();
  return body === '' ? undefined : body;
};
