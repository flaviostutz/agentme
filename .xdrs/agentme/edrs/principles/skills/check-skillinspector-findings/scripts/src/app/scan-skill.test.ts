import { ToolMissingError } from '../adapters/connectors/uvx/skillspector';

import { HaltError, scanSkill } from './scan-skill';
import { fakePorts, fixture } from './testkit_mock';

const skill = { name: 'demo', dir: '/skills/demo' };
const options = { runDir: '/run' };

describe('scanSkill', () => {
  it('scans a skill and returns its parsed result (happy flow)', async () => {
    const ports = fakePorts({ demo: await fixture('scan-active.json') });
    const outcome = await scanSkill(ports, skill, options);
    expect(outcome.scan?.issues).toHaveLength(3);
    expect(outcome.hasBaseline).toBe(false);
    expect(outcome.rawFile).toBe('/run/demo.skillspector.json');
    expect(ports.requests[0]?.baselineFile).toBeUndefined();
  });

  it('passes the baseline of the skill and reviews it (integration)', async () => {
    const ports = fakePorts(
      { demo: await fixture('scan-suppressed.json') },
      { '/skills/demo/.skillspector-baseline.yaml': await fixture('baseline.yaml') },
    );
    const outcome = await scanSkill(ports, skill, options);
    expect(ports.requests[0]?.baselineFile).toBe('/skills/demo/.skillspector-baseline.yaml');
    expect(outcome.hasBaseline).toBe(true);
    expect(outcome.review?.hygiene.length).toBeGreaterThan(0);
  });

  it('keeps going with a failure when the scan writes no output (edge case)', async () => {
    const outcome = await scanSkill(fakePorts({}), skill, options);
    expect(outcome.failure).toBe('no scan output (exit 3): line two');
    expect(outcome.scan).toBeUndefined();
  });

  it('halts when the version differs (adversarial/invalid)', async () => {
    const raw = await fixture('scan-active.json');
    const changed = raw.replace('"2.14.0"', '"3.0.0"');
    await expect(scanSkill(fakePorts({ demo: changed }), skill, options)).rejects.toThrow(
      HaltError,
    );
  });

  it('halts with the install directions when uv is missing (adversarial/invalid)', async () => {
    const ports = {
      ...fakePorts({}),
      scan: async () => {
        throw new ToolMissingError(
          'the launcher was not found on PATH: install it (see the Pre-flight of the skill)',
        );
      },
    };
    await expect(scanSkill(ports, skill, options)).rejects.toThrow(/launcher was not found/);
  });

  it('turns a baseline that is not YAML into a failure of that skill (adversarial/invalid)', async () => {
    const ports = fakePorts(
      { demo: await fixture('scan-suppressed.json') },
      { '/skills/demo/.skillspector-baseline.yaml': 'a: [' },
    );
    const outcome = await scanSkill(ports, skill, options);
    expect(outcome.failure).toMatch(/not valid YAML/);
  });

  it('removes the clean copy even when the scan fails (side-effect / isolation)', async () => {
    const removed: string[] = [];
    const ports = {
      ...fakePorts({}),
      removeCopy: async (copy: { dir: string }) => void removed.push(copy.dir),
    };
    await scanSkill(ports, skill, options);
    expect(removed).toEqual(['/skills/demo']);
  });
});
