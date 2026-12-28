import { fixture } from './testkit_mock';
import { ContractError, parseScan } from './scan-result';

describe('parseScan', () => {
  it('reads the recorded active scan (contract)', async () => {
    const scan = parseScan(await fixture('scan-active.json'));
    expect(scan.score).toBe(59);
    expect(scan.recommendation).toBe('DO_NOT_INSTALL');
    expect(scan.complete).toBe(true);
    expect(scan.coveragePercent).toBe(100);
    expect(scan.issues.map((issue) => issue.id)).toEqual(['SC2', 'TM2', 'LP3']);
    expect(scan.issues[0]).toMatchObject({ severity: 'HIGH', file: 'scripts/run.sh', line: 2 });
    expect(scan.suppressed).toEqual([]);
  });

  it('reads suppressed issues with their baseline reason (contract)', async () => {
    const scan = parseScan(await fixture('scan-suppressed.json'));
    expect(scan.issues).toEqual([]);
    expect(scan.suppressed).toHaveLength(3);
    expect(scan.suppressed[0]?.suppressionReason).toBe('Test reason');
  });

  it('halts when the SkillSpector version differs (adversarial/invalid)', async () => {
    const raw = await fixture('scan-active.json');
    const changed = raw.replace('"2.14.0"', '"2.15.0"');
    expect(() => parseScan(changed)).toThrow(/2\.15\.0 answered, this skill reads 2\.14\.0/);
  });

  it('halts when an LLM scan was reported (adversarial/invalid)', async () => {
    const raw = await fixture('scan-active.json');
    const llm = raw.replace('"llm_requested": false', '"llm_requested": true');
    expect(() => parseScan(llm)).toThrow(ContractError);
  });

  it.each([['risk_assessment'], ['analysis_completeness'], ['metadata']])(
    'halts when %s is missing (adversarial/invalid)',
    async (key) => {
      const report = JSON.parse(await fixture('scan-active.json')) as Record<string, unknown>;
      delete report[key];
      expect(() => parseScan(JSON.stringify(report))).toThrow(ContractError);
    },
  );

  it('halts when the scan did not complete or is not JSON (adversarial/invalid)', async () => {
    const report = JSON.parse(await fixture('scan-active.json')) as Record<string, unknown>;
    report['execution_successful'] = false;
    expect(() => parseScan(JSON.stringify(report))).toThrow(/did not complete/);
    expect(() => parseScan('not json')).toThrow(/not valid JSON/);
  });

  it('halts on an issue without a known severity (adversarial/invalid)', async () => {
    const report = JSON.parse(await fixture('scan-active.json')) as {
      issues: Record<string, unknown>[];
    };
    report.issues[0] = { id: 'X1', severity: 'SEVERE' };
    expect(() => parseScan(JSON.stringify(report))).toThrow(/no id or severity/);
  });
});
