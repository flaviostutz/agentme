import { parsePrUrl, parseProjectUrl, parseWorkItemUrl } from './urls';

describe('parseProjectUrl', () => {
  it('accepts modern and legacy project URLs', () => {
    expect(parseProjectUrl('https://dev.azure.com/contoso/My%20Proj')).toEqual({
      orgUrl: 'https://dev.azure.com/contoso',
      project: 'My%20Proj',
    });
    expect(parseProjectUrl('https://contoso.visualstudio.com/Widgets/?x=1')).toEqual({
      orgUrl: 'https://dev.azure.com/contoso',
      project: 'Widgets',
    });
  });

  it('rejects an organization-only or foreign URL (adversarial/invalid)', () => {
    expect(() => parseProjectUrl('https://dev.azure.com/contoso')).toThrow(/unrecognized/);
    expect(() => parseProjectUrl('https://github.com/a/b')).toThrow(/unrecognized/);
  });
});

describe('parsePrUrl', () => {
  it('accepts modern and legacy URLs', () => {
    const modern = parsePrUrl(
      'https://dev.azure.com/contoso/Widgets/_git/widgets-api/pullrequest/1029',
    );
    expect(modern.apiBase).toBe(
      'https://dev.azure.com/contoso/Widgets/_apis/git/repositories/widgets-api/pullRequests/1029',
    );
    expect(modern.webUrl).toBe(
      'https://dev.azure.com/contoso/Widgets/_git/widgets-api/pullrequest/1029',
    );
    const legacy = parsePrUrl(
      'https://contoso.visualstudio.com/Widgets/_git/widgets-api/pullrequest/7?_a=files',
    );
    expect([legacy.org, legacy.project, legacy.repo, legacy.pr, legacy.orgUrl]).toEqual([
      'contoso',
      'Widgets',
      'widgets-api',
      7,
      'https://dev.azure.com/contoso',
    ]);
  });

  it('rejects other URLs with a usage error', () => {
    expect(() => parsePrUrl('https://github.com/a/b/pull/1')).toThrow(/unrecognized/);
    expect(() => parsePrUrl(undefined as unknown as string)).toThrow(/unrecognized/);
  });
});

describe('parseWorkItemUrl', () => {
  it('parses the modern form and keeps encoded project names', () => {
    const ref = parseWorkItemUrl(
      'https://dev.azure.com/contoso/My%20Project/_workitems/edit/321?x=1#y',
    );
    expect(ref).toMatchObject({
      org: 'contoso',
      project: 'My%20Project',
      projectName: 'My Project',
      id: 321,
      orgUrl: 'https://dev.azure.com/contoso',
      webUrl: 'https://dev.azure.com/contoso/My%20Project/_workitems/edit/321',
    });
  });

  it('parses the legacy visualstudio.com form', () => {
    expect(parseWorkItemUrl('https://contoso.visualstudio.com/Widgets/_workitems/edit/9/').id).toBe(
      9,
    );
  });

  it.each([
    ['https://dev.azure.com/contoso/Widgets/_boards/board/t/Team/Stories?workitem=9', 9],
    ['https://dev.azure.com/contoso/Widgets/_backlogs/backlog/Team/Stories?a=1&workItem=12#x', 12],
    ['https://contoso.visualstudio.com/Widgets/_boards/board/t/Team/Stories?workitem=7', 7],
  ])('resolves the work item open on a board or backlog URL %s', (url, id) => {
    expect(parseWorkItemUrl(url)).toMatchObject({
      id,
      org: 'contoso',
      project: 'Widgets',
      webUrl: `https://dev.azure.com/contoso/Widgets/_workitems/edit/${id}`,
    });
  });

  it.each([
    'https://dev.azure.com/contoso/Widgets/_boards/board/t/Team/Stories',
    'https://dev.azure.com/contoso/Widgets/_boards/board/t/Team/Stories?workitem=abc',
    'https://dev.azure.com/contoso/Widgets/_queries/query/abc?workitem=9',
    'https://dev.azure.com/contoso/Widgets/_queries/query/abc',
    'https://github.com/acme/widgets/issues/1',
    'not a url',
  ])('rejects %s', (url) => {
    expect(() => parseWorkItemUrl(url)).toThrow(/unrecognized Azure DevOps work item URL/);
  });

  it('rejects pull request URLs with a specific message (adversarial/invalid)', () => {
    expect(() =>
      parseWorkItemUrl('https://dev.azure.com/contoso/Widgets/_git/widgets-api/pullrequest/1'),
    ).toThrow(/pull request URL/);
  });
});
