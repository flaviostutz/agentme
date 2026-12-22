import { spawnFailure } from './cli-spawn';

describe('spawnFailure', () => {
  it('explains a missing binary instead of the empty stderr of ENOENT (edge case)', () => {
    const enoent = Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT', stderr: '' });
    const failure = spawnFailure('gh', enoent);
    expect(failure.message).toBe(
      'gh not found on PATH: install it (see the Pre-flight of the skill)',
    );
    expect(failure.stderr).toBeUndefined();
  });

  it('keeps any other failure untouched', () => {
    const failed = Object.assign(new Error('Command failed'), { code: 1, stderr: 'HTTP 404' });
    expect(spawnFailure('gh', failed)).toBe(failed);
  });
});
