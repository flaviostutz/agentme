import * as commons from './index';

describe('skill-commons index', () => {
  it('exports the throttle and rate-limit API that dependent skills use (acceptance)', () => {
    expect(Object.keys(commons).sort()).toEqual(
      expect.arrayContaining([
        'DEFAULT_MAX_RPS',
        'RateLimitedError',
        'createThrottle',
        'extractMaxRps',
        'httpRateLimitWait',
        'parseMaxRps',
        'retryAfterMs',
        'spawnFailure',
        'systemClock',
        'withRateLimitRetry',
      ]),
    );
  });

  it('exports the findings and actions standard API (acceptance)', () => {
    expect(Object.keys(commons).sort()).toEqual(
      expect.arrayContaining([
        'buildStandardFile',
        'escapeMarkdown',
        'parseStandardFile',
        'readStandardFile',
        'redactRecord',
        'validateStandardFile',
        'writeStandardFile',
      ]),
    );
  });
});
