import { prismaCounts, runPrismaCount } from './prisma';
import { candidate, createWorld, getJson } from './world_mock';

describe('prisma', () => {
  it('counts every stage', () => {
    const candidates = [
      candidate({ id: 'S1' }),
      candidate({ id: 'S2', kind: 'grey' }),
      candidate({ id: 'S3', isRetracted: true }),
      candidate({
        id: 'S4',
        venue: {
          name: 'x',
          isCore: false,
          isInDoaj: false,
          isSuspectedHijacked: true,
          listed: false,
        },
      }),
      candidate({ id: 'S5' }),
      candidate({ id: 'S6' }),
      candidate({ id: 'S7' }),
    ];
    const screening = [
      { id: 'S1', decision: 'include', stage: 'fulltext', relevance: 'core', reason: null },
      { id: 'S2', decision: 'include', stage: 'abstract', relevance: 'core', reason: null },
      { id: 'S3', decision: 'include', stage: 'abstract', relevance: 'core', reason: null },
      { id: 'S4', decision: 'include', stage: 'abstract', relevance: 'core', reason: null },
      { id: 'S5', decision: 'exclude', stage: 'title', relevance: null, reason: 'off-topic' },
      { id: 'S6', decision: 'include', stage: 'title', relevance: 'core', reason: null },
      { id: 'S6', decision: 'exclude', stage: 'fulltext', relevance: null, reason: 'no-access' },
    ] as const;
    const log = [
      { origin: 'search', detail: null, received: 9, duplicates: 2 },
      { origin: 'child', detail: 'kid', received: 1, duplicates: 1 },
    ];
    const prisma = prismaCounts(candidates, [...screening], log);
    expect(prisma).toMatchObject({
      identified: { search: 9, 'child:kid': 1 },
      identifiedTotal: 10,
      duplicatesRemoved: 3,
      screened: 6,
      notYetScreened: 1,
      excludedTitleAbstract: { 'off-topic': 1 },
      fullTextAssessed: 2,
      excludedFullText: { 'no-access': 1 },
      removedByRule: { retracted: 1, 'suspected-hijacked-venue': 1 },
      included: { total: 2, scholarly: 1, grey: 1 },
    });
  });

  it('writes prisma.json and prints the table', () => {
    const world = createWorld();
    expect(runPrismaCount(['--run', 'run'], world.deps)).toBe(0);
    expect(getJson(world, 'run/data/prisma.json')).toMatchObject({ identifiedTotal: 0 });
    expect(world.stdout.join('')).toContain('| Included | 0 | scholarly 0, grey 0 |');
  });
});
