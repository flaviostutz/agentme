import {
  countWords,
  ratioReport,
  runReviewRatioCheck,
  sectionBudgets,
  splitSections,
} from './ratio';
import { createWorld } from './world_mock';

const words = (count: number): string => Array.from({ length: count }, () => 'word').join(' ');

const doc = (intro: number, methods: number, results: number, discussion: number): string =>
  [
    '# Title',
    '## Abstract',
    words(10),
    '## Introduction',
    words(intro),
    '## Methods',
    words(methods),
    '## Results',
    words(results),
    '| a | b |',
    '|---|---|',
    '| c | d |',
    '## Discussion',
    words(discussion),
    '## References',
    words(500),
  ].join('\n');

describe('countWords', () => {
  it('mirrors the write-research counter', () => {
    expect(countWords('Hello **world** [link](http://x) `code` ![img](p.png)')).toBe(5);
    expect(countWords('```\nignored block\n```\n| a | b |\n|---|---|')).toBe(2);
    expect(countWords("It's — Amazônia's 2024")).toBe(3);
  });

  it('splits sections and ignores the title', () => {
    expect([...splitSections('# T\nx\n## A\none\n## B\ntwo').keys()]).toEqual(['A', 'B']);
  });
});

describe('ratioReport', () => {
  it('passes a balanced document under the cap', () => {
    const report = ratioReport(doc(300, 500, 600, 400), 'standard');
    expect(report.ok).toBe(true);
    expect(report.proseWords).toBe(1810);
    expect(report.counts['Results']).toBe(604);
    expect(report.prose['Results']).toBe(600);
  });

  it('leaves tables out of the ratio', () => {
    const table = Array.from({ length: 200 }, () => '| many | table | words | here |').join('\n');
    const report = ratioReport(doc(300, 500, 600, 400).replace('| c | d |', table), 'standard');
    expect(report.ratio.every((row) => row.ok)).toBe(true);
  });

  it('fails a section over its policy cap', () => {
    const report = ratioReport(doc(300, 500, 600, 400).replace(words(10), words(200)), 'deep');
    expect(report.sections.find((row) => row.section === 'Abstract')).toMatchObject({
      words: 200,
      ok: false,
    });
    expect(report.ok).toBe(false);
  });

  it('fails an unbalanced document or one over the cap', () => {
    expect(ratioReport(doc(900, 500, 600, 400), 'standard').ok).toBe(false);
    const big = ratioReport(doc(450, 750, 900, 600), 'quick');
    expect(big.capOk).toBe(false);
  });

  it('handles an empty body', () => {
    expect(
      ratioReport('# only title', 'deep').ratio.every((row) => !row.ok || row.actual === 0),
    ).toBe(true);
  });
});

describe('sectionBudgets', () => {
  it('splits the body by the 3:5:6:4 ratio under the policy caps', () => {
    expect(sectionBudgets('standard')).toEqual({
      Abstract: 180,
      Conclusion: 350,
      Introduction: 578,
      Methods: 963,
      Results: 1156,
      Discussion: 771,
    });
    const deep = sectionBudgets('deep');
    expect(deep.Introduction).toBe(665);
    expect(deep.Methods).toBe(1140);
  });
});

describe('runReviewRatioCheck', () => {
  it('prints budgets without a file', () => {
    const world = createWorld();
    expect(runReviewRatioCheck(['--preset', 'quick', '--budgets'], world.deps)).toBe(0);
    expect(world.stdout.join('')).toContain('Results\t~700\t(hard cap 1800)');
  });

  it('exits 0 when OK and 3 when it needs revision', () => {
    const world = createWorld();
    world.files.set('ok.md', doc(300, 500, 600, 400));
    world.files.set('bad.md', doc(100, 500, 600, 400));
    expect(runReviewRatioCheck(['--file', 'ok.md', '--preset', 'standard'], world.deps)).toBe(0);
    expect(world.stdout.join('')).toContain('Introduction: actual=16.7% target=16.7%');
    expect(runReviewRatioCheck(['--file', 'bad.md', '--preset', 'standard'], world.deps)).toBe(3);
    expect(world.stdout.join('')).toContain('REVISE');
  });

  it('validates inputs', () => {
    const world = createWorld();
    expect(() =>
      runReviewRatioCheck(['--file', 'none.md', '--preset', 'quick'], world.deps),
    ).toThrow(/not found/);
    world.files.set('a.md', '');
    expect(() => runReviewRatioCheck(['--file', 'a.md', '--preset', 'huge'], world.deps)).toThrow(
      /--preset/,
    );
  });
});
