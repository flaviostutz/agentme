// Reads the contextual fixes written by the agent (finding key -> short fix text). Judgement enters the
// script only as this validated JSON (agentme-edr-policy-005 rule 12); the text is escaped when rendered.
import { FIX_MAX_WORDS } from '../shared/constants';

import { HaltError } from './scan-skill';

export type Fixes = Readonly<Record<string, string>>;

const MAX_CHARS = 200;

export const parseFixes = (text: string): Fixes => {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new HaltError('fixes file is not valid JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new HaltError('fixes file must be a JSON object of finding key to fix text');
  }
  const fixes: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const fix = typeof value === 'string' ? value.replaceAll(/\s+/g, ' ').trim() : '';
    if (fix === '') throw new HaltError(`fix for ${key} must be a non-empty text`);
    if (fix.split(' ').length > FIX_MAX_WORDS || fix.length > MAX_CHARS) {
      throw new HaltError(
        `fix for ${key} is longer than ${FIX_MAX_WORDS} words or ${MAX_CHARS} characters`,
      );
    }
    fixes[key] = fix;
  }
  return fixes;
};
