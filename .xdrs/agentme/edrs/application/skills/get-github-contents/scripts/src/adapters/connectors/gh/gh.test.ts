import { mkdtempSync, existsSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { Clock, Throttle } from '../../../shared/skill-commons';

import { createGh } from './gh';

const recordingThrottle = (): { throttle: Throttle; waits: string[] } => {
  const waits: string[] = [];
  return {
    waits,
    throttle: {
      wait: async (target): Promise<void> => {
        waits.push(target);
      },
      setMaxRps: (): void => {
        // Not used here.
      },
    },
  };
};

const fakeClock = (): { clock: Clock; sleeps: number[] } => {
  const sleeps: number[] = [];
  return {
    sleeps,
    clock: {
      now: () => 0,
      sleep: async (ms): Promise<void> => {
        sleeps.push(ms);
      },
    },
  };
};

describe('createGh', () => {
  it('invokes the configured binary with GH_PAGER=cat', async () => {
    const gh = createGh({ ...process.env, GH_BIN: process.execPath }, recordingThrottle().throttle);
    expect(await gh.run(['-e', 'process.stdout.write(process.env.GH_PAGER)'])).toBe('cat');
  });

  it('keeps extra words of GH_BIN as leading arguments', async () => {
    const gh = createGh(
      { ...process.env, GH_BIN: `${process.execPath} -p`, FORCE_COLOR: '0', NO_COLOR: '1' },
      recordingThrottle().throttle,
    );
    const output = await gh.run(['1+1']);
    expect(output.trim()).toBe('2');
  });

  it('waits on the throttle for api.github.com or GH_HOST before each call (happy flow)', async () => {
    const recorded = recordingThrottle();
    const gh = createGh({ ...process.env, GH_BIN: process.execPath }, recorded.throttle);
    await gh.run(['-e', '0']);
    await gh.run(['-e', '0']);
    const enterprise = createGh(
      { ...process.env, GH_BIN: process.execPath, GH_HOST: 'ghe.example.com' },
      recorded.throttle,
    );
    await enterprise.run(['-e', '0']);
    expect(recorded.waits).toEqual(['api.github.com', 'api.github.com', 'ghe.example.com']);
  });

  it('rejects with the CLI stderr when gh fails (edge case)', async () => {
    const gh = createGh({ ...process.env, GH_BIN: process.execPath }, recordingThrottle().throttle);
    await expect(
      gh.run(['-e', 'process.stderr.write("gh: HTTP 404"); process.exit(1)']),
    ).rejects.toMatchObject({ stderr: 'gh: HTTP 404' });
  });

  it('names the missing binary instead of an empty error when gh is not installed (edge case)', async () => {
    const gh = createGh(
      { ...process.env, GH_BIN: 'agentme-missing-gh-binary' },
      recordingThrottle().throttle,
    );
    await expect(gh.run(['version'])).rejects.toThrow(
      'agentme-missing-gh-binary not found on PATH: install it (see the Pre-flight of the skill)',
    );
  });

  describe('rate limits (agentme-edr-129)', () => {
    const flaky = (dir: string): string => {
      const marker = path.join(dir, 'seen');
      const script = path.join(dir, 'gh.js');
      writeFileSync(
        script,
        `const fs=require('fs');if(!fs.existsSync(${JSON.stringify(marker)})){fs.writeFileSync(${JSON.stringify(marker)},'1');process.stderr.write('HTTP 403: API rate limit exceeded');process.exit(1)}process.stdout.write('ok')`,
      );
      return `${process.execPath} ${script}`;
    };

    it('waits 5 s and retries once after a rate-limit error (integration)', async () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'gh-rl-'));
      const { clock, sleeps } = fakeClock();
      const recorded = recordingThrottle();
      const gh = createGh({ ...process.env, GH_BIN: flaky(dir) }, recorded.throttle, clock);
      expect(await gh.run([])).toBe('ok');
      expect(existsSync(path.join(dir, 'seen'))).toBe(true);
      expect(sleeps).toEqual([5000]);
      expect(recorded.waits).toHaveLength(2);
    });

    it('stops after a second rate-limit error without looping (edge case)', async () => {
      const { clock, sleeps } = fakeClock();
      const gh = createGh(
        { ...process.env, GH_BIN: process.execPath },
        recordingThrottle().throttle,
        clock,
      );
      await expect(
        gh.run(['-e', 'process.stderr.write("API rate limit exceeded"); process.exit(1)']),
      ).rejects.toThrow('rate-limited again');
      expect(sleeps).toEqual([5000]);
    });
  });
});
