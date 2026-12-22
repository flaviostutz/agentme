import { compareActions } from './standard-compare';
import { action } from './standard-fixtures_mock';

describe('compareActions', () => {
  const previous = [
    action('old-a', ['f1', 'f2'], { title: 'Fix A', effort_days: 2 }),
    action('old-b', ['f3'], { title: 'Fix B', depends_on: ['old-a'] }),
    action('old-c', ['f9'], { title: 'Fix C' }),
  ];

  it('keeps the previous key of a matched action and rewrites references (acceptance)', () => {
    const { actions, resolved } = compareActions(previous, [
      action('new-a', ['f1', 'f2', 'f4'], { title: 'Fix A', effort_days: 3 }),
      action('new-b', ['f3'], { title: 'Fix B', depends_on: ['new-a'], related: ['new-a'] }),
      action('new-d', ['f7'], { title: 'Fix D' }),
    ]);
    expect(actions.map((item) => item.key)).toEqual(['old-a', 'old-b', 'new-d']);
    expect(actions[0]).toMatchObject({ change: 'changed' });
    expect(actions[0].changelog).toEqual(
      expect.arrayContaining([
        'effort_days: 2 -> 3',
        'findings: producer-a:f1, producer-a:f2 -> producer-a:f1, producer-a:f2, producer-a:f4',
      ]),
    );
    expect(actions[1]).toMatchObject({
      change: 'unchanged',
      depends_on: ['old-a'],
      related: ['old-a'],
    });
    expect(actions[2]).toMatchObject({ change: 'new' });
    expect(resolved.map((item) => item.key)).toEqual(['old-c']);
  });

  it('adds a suffix when a new key collides with a kept one', () => {
    const { actions } = compareActions(
      [action('x', ['f1'])],
      [action('y', ['f1']), action('x', ['f8'])],
    );
    expect(actions.map((item) => item.key)).toEqual(['x', 'x-2']);
  });

  it('does not match below half of the findings and drops an old changelog', () => {
    const { actions, resolved } = compareActions(
      [action('p', ['f1', 'f2', 'f3', 'f4'])],
      [action('q', ['f1'], { changelog: ['stale'] })],
    );
    expect(actions[0]).toMatchObject({ key: 'q', change: 'new' });
    expect(resolved).toHaveLength(1);
  });

  it('marks title and description edits without printing their text', () => {
    const { actions } = compareActions(
      [action('k', ['f1'], { title: 'One', description: 'a' })],
      [action('k', ['f1'], { title: 'Two', description: 'b' })],
    );
    expect(actions[0].changelog).toEqual(['title changed', 'description changed']);
  });
});
