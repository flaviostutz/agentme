import { buildDigest } from './digest';
import { call, trace, turn } from './world_mock';

const reads = (i: number, extra = {}): ReturnType<typeof turn> =>
  turn(i, [call('Read', { argHash: `r${i}`, ...extra })]);

describe('buildDigest', () => {
  const activations = [
    { name: 'old-skill', turn: 0, via: 'skill-tool' as const },
    { name: 'target', turn: 1, via: 'skill-tool' as const },
    { name: 'optimize-skill', turn: 6, via: 'skill-tool' as const },
  ];
  const turns = [
    turn(0, [call('Skill')]),
    reads(1),
    reads(2),
    reads(3),
    turn(4, [
      call('Bash', { argHash: 'same', error: true }),
      call('Bash', { argHash: 'same', error: true }),
    ]),
    turn(5, [call('Bash', { argHash: 'same', resultChars: 900, empty: true })], {
      sidechain: true,
    }),
    turn(6, [call('Skill')]),
    turn(7, [call('Bash')]),
  ];

  it('picks the latest non-self skill, ends the window before optimize-skill and measures it (acceptance)', () => {
    const d = buildDigest(trace(turns, activations));
    expect(d.target).toBe('target');
    expect(d.targetCandidates).toEqual(['old-skill', 'target']);
    expect(d.window).toEqual({ fromTurn: 1, toTurn: 5, turns: 5 });
    expect(d.totals).toMatchObject({
      calls: 6,
      errors: 2,
      emptyResults: 1,
      resultChars: 950,
      firstInTokens: 101,
    });
    expect(d.batches).toEqual({ parallelTurns: 1, singleCallTurns: 4 });
    expect(d.sequentialIndependent).toEqual([{ fromTurn: 1, toTurn: 3, tools: ['Read'] }]);
    expect(d.repeatedCalls[0]).toMatchObject({
      tool: 'Bash',
      count: 3,
      errors: 2,
      turns: [4, 4, 5],
    });
    expect(d.largestResults[0]).toMatchObject({ resultChars: 900, tool: 'Bash' });
    expect(d.subagent).toEqual({ turns: 1, calls: 1, resultChars: 900 });
    expect(d.skillsInWindow).toEqual(['target']);
    expect(d.slowTurns[0].durationMs).toBe(1000);
    expect(d.skill).toBeNull();
  });

  it('uses the end of the trace when optimize-skill never ran, and honours --target (edge case)', () => {
    const d = buildDigest(trace(turns, activations.slice(0, 2)), 'old-skill');
    expect(d.target).toBe('old-skill');
    expect(d.window.toTurn).toBe(7);
  });

  it('reports which skill resources were used and which were not (integration)', () => {
    const t = trace(
      [turn(0, [call('Read', { touched: ['/s/references/a.md', '/s/scripts/run.ts'] })])],
      [{ name: 'x', turn: 0, via: 'file-read' }],
    );
    const d = buildDigest(t, undefined, {
      words: 120,
      scripts: ['run.ts', 'other.ts'],
      references: ['a.md', 'b.md'],
    });
    expect(d.skill).toEqual({
      words: 120,
      scriptsUsed: ['run.ts'],
      scriptsUnused: ['other.ts'],
      referencesRead: ['a.md'],
      referencesUnread: ['b.md'],
    });
  });

  it('fails with a usage error when no activation exists or the target is unknown (adversarial/invalid)', () => {
    expect(() => buildDigest(trace([turn(0, [])]))).toThrow('no skill activation');
    expect(() => buildDigest(trace(turns, activations), 'nope')).toThrow(
      '"nope" has no activation',
    );
    expect(() =>
      buildDigest(trace(turns, [{ name: 'optimize-skill', turn: 0, via: 'skill-tool' }])),
    ).toThrow('no skill activation');
  });

  it('handles a trace window with no turns and no calls (edge case)', () => {
    const d = buildDigest(trace([], [{ name: 'a', turn: 0, via: 'skill-tool' }]));
    expect(d.totals.peakInTokens).toBe(0);
    expect(d.window.turns).toBe(0);
  });
});
