import { action, actionsFile } from './standard-fixtures_mock';
import { isDeniedPath, isSensitivePath, redactRecord } from './standard-sensitive';

describe('sensitive attributes', () => {
  const file = {
    ...actionsFile(),
    field_meta: {
      description: { meaning: 'Steps of the action', sensitive: false },
      affected_elements: { meaning: 'Elements the action changes', sensitive: false },
      'affected_elements[].source': { meaning: 'Where the element comes from', sensitive: true },
      clues: { meaning: 'Private leads', sensitive: false },
      other: { meaning: 'Something', sensitive: true },
    },
  };

  it('matches the deny-list on name segments, whatever field_meta says (acceptance)', () => {
    expect(isDeniedPath('clues')).toBe(true);
    expect(isDeniedPath('owner.Assignee[].name')).toBe(true);
    expect(isDeniedPath('description')).toBe(false);
    expect(isDeniedPath('notes_count')).toBe(false);
  });

  it('inherits sensitivity from the nearest ancestor and counts unknown paths as sensitive', () => {
    expect(isSensitivePath(file.field_meta, 'affected_elements[].where')).toBe(false);
    expect(isSensitivePath(file.field_meta, 'affected_elements[].source')).toBe(true);
    expect(isSensitivePath(file.field_meta, 'unknown')).toBe(true);
    expect(isSensitivePath(file.field_meta, '')).toBe(true);
  });

  it('removes sensitive and denied attributes and keeps key and title', () => {
    const record = action('a1', ['f1'], {
      description: 'Do it',
      clues: 'secret',
      affected_elements: [{ element: 'x', source: 'internal' }],
      other: 'hidden',
    } as never);
    const { attributes, omitted } = redactRecord(file, record);
    expect(attributes).toMatchObject({ key: 'a1', title: 'Action a1', description: 'Do it' });
    expect(attributes.affected_elements).toEqual([{ element: 'x' }]);
    expect(omitted.sort()).toEqual([
      'affected_elements[].source',
      'clues',
      'findings',
      'other',
      'urgency',
    ]);
  });
});
