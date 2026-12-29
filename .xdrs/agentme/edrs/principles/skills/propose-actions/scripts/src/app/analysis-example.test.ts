import { readFileSync } from 'node:fs';
import nodePath from 'node:path';

import type { CandidateFinding } from '../shared/types';

import { defaultConfig } from './config';
import { validateAction } from './validate-action';

const SCHEMA = nodePath.resolve(__dirname, '../../../references/analysis-schema.md');

const exampleOf = (): Record<string, unknown> => {
  const text = readFileSync(SCHEMA, 'utf8');
  const section = text.split('## Example')[1];
  const match = /```json\n([\s\S]*?)\n```/.exec(section);
  if (match === null) throw new Error('analysis-schema.md has no JSON example');
  return JSON.parse(match[1]) as Record<string, unknown>;
};

const pending = (producer: string, key: string): [string, CandidateFinding] => [
  `${producer}:${key}`,
  {
    producer,
    key,
    title: key,
    source_file: '/f.json',
    severity: 'medium',
    status: 'open',
    urgency: 'later',
    cluster: 'c',
  },
];

describe('the example action of analysis-schema.md', () => {
  it('passes the validator that upsert-action uses', () => {
    const example = exampleOf();
    const issues = validateAction(example, 0, {
      config: defaultConfig(),
      pending: new Map([pending('code-scanner', 'CS-1'), pending('audit-tool', 'AT-7')]),
      others: [],
    });
    expect(issues).toEqual([]);
    expect(Array.isArray(example.doubts)).toBe(true);
    expect(Array.isArray(example.not_available)).toBe(true);
  });
});
