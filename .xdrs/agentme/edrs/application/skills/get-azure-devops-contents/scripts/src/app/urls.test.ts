import {
  isOrgUrl,
  parsePipelineUrl,
  parsePrUrl,
  parseProjectUrl,
  parseRepoUrl,
  parseRunUrl,
  parseWorkItemUrl,
} from './urls';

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

describe('isOrgUrl', () => {
  it.each([
    ['https://dev.azure.com/contoso/p/_apis/wit/attachments/1', true],
    ['https://dev.azure.com/Contoso/p/_apis/wit/attachments/1', true],
    ['https://contoso.visualstudio.com/p/_apis/wit/attachments/1', true],
    ['https://dev.azure.com/other/p/_apis/wit/attachments/1', false],
    ['https://dev.azure.com.evil.com/contoso/p', false],
    ['http://dev.azure.com/contoso/p', false],
    ['https://evil.com/dev.azure.com/contoso/', false],
    ['nonsense', false],
  ])('%s -> %s', (url, expected) => {
    expect(isOrgUrl(url, 'contoso')).toBe(expected);
  });
});

describe('pipeline URL parsers', () => {
  it('parses project URLs, including legacy and DefaultCollection forms', () => {
    expect(
      parseProjectUrl('https://dev.azure.com/contoso/My%20Project/_build?definitionId=1'),
    ).toMatchObject({
      org: 'contoso',
      project: 'My%20Project',
      projectName: 'My Project',
      apiBase: 'https://dev.azure.com/contoso/My%20Project/_apis',
    });
    expect(
      parseProjectUrl('https://contoso.visualstudio.com/DefaultCollection/Widgets'),
    ).toMatchObject({
      org: 'contoso',
      project: 'Widgets',
    });
    expect(() => parseProjectUrl('https://dev.azure.com/contoso')).toThrow(/project URL/);
    expect(() => parseProjectUrl('https://dev.azure.com/contoso/_settings')).toThrow(/project URL/);
    expect(() => parseProjectUrl('http://dev.azure.com/contoso/Widgets')).toThrow(/project URL/);
    expect(() => parseProjectUrl('https://example.com/contoso/Widgets')).toThrow(/project URL/);
    expect(() => parseProjectUrl('not a url')).toThrow(/project URL/);
  });

  it('parses web, https clone and ssh clone repository URLs', () => {
    for (const url of [
      'https://dev.azure.com/contoso/Widgets/_git/widgets',
      'https://dev.azure.com/contoso/Widgets/_git/widgets?path=/src',
      'https://contoso@dev.azure.com/contoso/Widgets/_git/widgets',
      'git@ssh.dev.azure.com:v3/contoso/Widgets/widgets',
    ]) {
      expect(parseRepoUrl(url)).toMatchObject({
        org: 'contoso',
        projectName: 'Widgets',
        repo: 'widgets',
      });
    }
    expect(parseRepoUrl('git@ssh.dev.azure.com:v3/contoso/My%20Project/widgets').project).toBe(
      'My%20Project',
    );
    expect(() => parseRepoUrl('https://dev.azure.com/contoso/Widgets/_build')).toThrow(
      /repository URL/,
    );
    expect(() => parseRepoUrl('https://dev.azure.com/contoso/Widgets/_git')).toThrow(
      /repository URL/,
    );
  });

  it('parses pipeline and run URLs and keeps them apart', () => {
    expect(
      parsePipelineUrl('https://dev.azure.com/contoso/Widgets/_build?definitionId=12').pipelineId,
    ).toBe(12);
    expect(
      parsePipelineUrl('https://dev.azure.com/contoso/Widgets/_build/definition?definitionId=12')
        .pipelineId,
    ).toBe(12);
    expect(() =>
      parsePipelineUrl(
        'https://dev.azure.com/contoso/Widgets/_build/results?buildId=9&definitionId=12',
      ),
    ).toThrow(/run URL/);
    expect(() => parsePipelineUrl('https://dev.azure.com/contoso/Widgets/_build')).toThrow(
      /definitionId/,
    );
    expect(() =>
      parsePipelineUrl('https://dev.azure.com/contoso/Widgets/_release?definitionId=1'),
    ).toThrow(/definitionId/);
    expect(
      parseRunUrl('https://dev.azure.com/contoso/Widgets/_build/results?buildId=9001&view=logs')
        .runId,
    ).toBe(9001);
    expect(() => parseRunUrl('https://dev.azure.com/contoso/Widgets/_build?buildId=9001')).toThrow(
      /run URL/,
    );
    expect(() =>
      parseRunUrl('https://dev.azure.com/contoso/Widgets/_build/results?buildId=x'),
    ).toThrow(/run URL/);
  });
});
