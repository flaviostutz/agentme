import { PLACEHOLDER_REASON, parseBaseline, reviewBaseline } from './baseline';
import { fixture } from './testkit_mock';
import { parseScan } from './scan-result';

const entry = (rule: string, reason: string): string =>
  `- hash: sha256:aa\n  rule_id: ${rule}\n  file: SKILL.md\n  reason: ${reason}\n`;

describe('parseBaseline', () => {
  it('reads the recorded baseline (contract)', async () => {
    const baseline = parseBaseline(await fixture('baseline.yaml'));
    expect(baseline.entries.map((item) => item.ruleId)).toEqual(['LP3', 'SC2', 'TM2']);
    expect(baseline.entries[0]).toMatchObject({ file: 'SKILL.md', reason: 'Test reason' });
  });

  it('rejects invalid YAML and non-mappings (adversarial/invalid)', () => {
    expect(() => parseBaseline('a: [')).toThrow(/not valid YAML/);
    expect(() => parseBaseline('')).toThrow(/empty/);
  });

  it('reads a baseline without fingerprints as empty (edge case)', () => {
    expect(parseBaseline('version: 2\nrules: []\n').entries).toEqual([]);
  });
});

describe('reviewBaseline', () => {
  it('flags the placeholder reason as a finding (adversarial/invalid)', async () => {
    const scan = parseScan(await fixture('scan-suppressed.json'));
    const baseline = parseBaseline(
      `fingerprints:\n${entry('LP3', `"${PLACEHOLDER_REASON}"`)}${entry('SC2', 'A long specific reason for this')}`,
    );
    const { hygiene } = reviewBaseline(baseline, scan);
    expect(hygiene.filter((item) => item.kind === 'placeholder-reason')).toHaveLength(1);
  });

  it('flags thin reasons and an empty reason (edge case)', async () => {
    const scan = parseScan(await fixture('scan-suppressed.json'));
    const { hygiene } = reviewBaseline(parseBaseline(await fixture('baseline.yaml')), scan);
    expect(hygiene.filter((item) => item.kind === 'thin-reason')).toHaveLength(3);
    const empty = reviewBaseline(parseBaseline(`fingerprints:\n${entry('LP3', "''")}`), scan);
    expect(empty.hygiene[0]?.kind).toBe('placeholder-reason');
  });

  it('flags a suppressed critical or high finding with its reason (adversarial/invalid)', async () => {
    const scan = parseScan(await fixture('scan-suppressed.json'));
    const { hygiene } = reviewBaseline(parseBaseline(await fixture('baseline.yaml')), scan);
    const severe = hygiene.filter((item) => item.kind === 'suppressed-severe');
    expect(severe.map((item) => item.ruleId)).toEqual(['SC2', 'TM2']);
    expect(severe[0]?.detail).toContain('Test reason');
  });

  it('reports baseline entries that match no suppressed finding as stale (edge case)', async () => {
    const scan = parseScan(await fixture('scan-suppressed.json'));
    const baseline = parseBaseline(
      `fingerprints:\n${entry('XX9', 'A long specific reason for this')}`,
    );
    expect(reviewBaseline(baseline, scan).stale.map((item) => item.ruleId)).toEqual(['XX9']);
    expect(reviewBaseline(parseBaseline(await fixture('baseline.yaml')), scan).stale).toEqual([]);
  });
});
