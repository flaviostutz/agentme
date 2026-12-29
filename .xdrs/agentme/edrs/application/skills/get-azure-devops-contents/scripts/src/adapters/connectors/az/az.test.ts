import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { Clock, Throttle } from '../../../shared/skill-commons';

import { createAz } from './az';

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

describe('createAz', () => {
  it('invokes the configured binary', async () => {
    const az = createAz({ ...process.env, AZ_BIN: process.execPath }, recordingThrottle().throttle);
    expect(await az.run(['-e', 'process.stdout.write("ok")'])).toBe('ok');
  });

  it('keeps extra words of AZ_BIN as leading arguments and defaults to az', async () => {
    const az = createAz(
      { ...process.env, AZ_BIN: `${process.execPath} -p`, FORCE_COLOR: '0', NO_COLOR: '1' },
      recordingThrottle().throttle,
    );
    const output = await az.run(['1+1']);
    expect(output.trim()).toBe('2');
    await expect(
      createAz({ PATH: '' }, recordingThrottle().throttle).run(['--version']),
    ).rejects.toThrow();
  });

  it('waits on the throttle for the host of the first https argument (happy flow)', async () => {
    const recorded = recordingThrottle();
    const az = createAz({ ...process.env, AZ_BIN: process.execPath }, recorded.throttle);
    await az.run(['-e', '0', 'https://dev.azure.com/acme/_apis/projects']);
    await az.run(['-e', '0', 'https://acme.visualstudio.com/_apis/x']);
    await az.run(['-e', '0']);
    expect(recorded.waits).toEqual(['dev.azure.com', 'acme.visualstudio.com', 'dev.azure.com']);
  });

  it('names the missing binary instead of an empty error when az is not installed (edge case)', async () => {
    const az = createAz(
      { ...process.env, AZ_BIN: 'agentme-missing-az-binary' },
      recordingThrottle().throttle,
    );
    await expect(az.run(['version'])).rejects.toThrow(
      'agentme-missing-az-binary not found on PATH: install it (see the Pre-flight of the skill)',
    );
  });

  describe('rate limits (agentme-edr-129)', () => {
    it('waits 5 s and retries once after a rate-limit error (integration)', async () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'az-rl-'));
      const marker = path.join(dir, 'seen');
      const script = path.join(dir, 'az.js');
      writeFileSync(
        script,
        `const fs=require('fs');if(!fs.existsSync(${JSON.stringify(marker)})){fs.writeFileSync(${JSON.stringify(marker)},'1');process.stderr.write('TF400733: too many requests');process.exit(1)}process.stdout.write('ok')`,
      );
      const { clock, sleeps } = fakeClock();
      const recorded = recordingThrottle();
      const az = createAz(
        { ...process.env, AZ_BIN: `${process.execPath} ${script}` },
        recorded.throttle,
        clock,
      );
      expect(await az.run([])).toBe('ok');
      expect(sleeps).toEqual([5000]);
      expect(recorded.waits).toHaveLength(2);
    });

    it('stops after a second rate-limit error without looping (edge case)', async () => {
      const { clock, sleeps } = fakeClock();
      const az = createAz(
        { ...process.env, AZ_BIN: process.execPath },
        recordingThrottle().throttle,
        clock,
      );
      await expect(
        az.run(['-e', 'process.stderr.write("429 Too Many Requests"); process.exit(1)']),
      ).rejects.toThrow('rate-limited again');
      expect(sleeps).toEqual([5000]);
    });

    it('does not retry other failures (edge case)', async () => {
      const { clock, sleeps } = fakeClock();
      const az = createAz(
        { ...process.env, AZ_BIN: process.execPath },
        recordingThrottle().throttle,
        clock,
      );
      await expect(
        az.run(['-e', 'process.stderr.write("not found"); process.exit(1)']),
      ).rejects.toMatchObject({ stderr: 'not found' });
      expect(sleeps).toEqual([]);
    });
  });
});
