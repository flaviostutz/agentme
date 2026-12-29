import type { StandardFile } from '../shared/skill-commons';

import { findUnsafeAttributes } from './unsafe-attributes';
import { fixture } from './world_mock';

describe('findUnsafeAttributes', () => {
  const file = {
    ...(JSON.parse(fixture('actions.json')) as StandardFile),
    field_meta: {
      description: { meaning: 'Steps of the action', sensitive: false },
      steps: { meaning: 'Steps', sensitive: false },
      'steps[].detail': { meaning: 'Detail of a step', sensitive: true },
      clues: { meaning: 'Private leads', sensitive: false },
      other: { meaning: 'Something', sensitive: true },
    },
  } as StandardFile;

  it('finds denied, sensitive and unknown paths in a payload', () => {
    expect(
      findUnsafeAttributes(file, {
        key: 'a',
        title: 'A',
        description: 'x',
        clues: 'y',
        other: 'z',
        unknown: 1,
      }),
    ).toEqual(['clues', 'other', 'unknown']);
  });

  it('descends into arrays and nested objects and accepts a safe payload', () => {
    expect(findUnsafeAttributes(file, { steps: [{ text: 'a', detail: 'b' }] })).toEqual([
      'steps[].detail',
    ]);
    expect(findUnsafeAttributes(file, { key: 'a', title: 'A', description: 'x' })).toEqual([]);
  });
});
