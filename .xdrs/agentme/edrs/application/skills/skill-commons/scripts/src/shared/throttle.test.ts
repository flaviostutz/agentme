import { createThrottle, extractMaxRps, hostOf, isLocalHost, parseMaxRps } from './throttle';
import type { Clock } from './throttle';

const fail = (message: string): Error => new Error(message);

const fakeClock = (): { clock: Clock; sleeps: number[]; time: () => number } => {
  let time = 1000;
  const sleeps: number[] = [];
  return {
    sleeps,
    time: () => time,
    clock: {
      now: () => time,
      sleep: async (ms) => {
        sleeps.push(ms);
        time += ms;
      },
    },
  };
};

describe('throttle', () => {
  it('spaces two requests to one host by 500 ms (happy flow)', async () => {
    const fake = fakeClock();
    const throttle = createThrottle(fake.clock);
    await throttle.wait('https://api.example.com/a');
    await throttle.wait('https://api.example.com/b');
    expect(fake.sleeps).toEqual([500]);
  });

  it('does not delay different hosts against each other (happy flow)', async () => {
    const fake = fakeClock();
    const throttle = createThrottle(fake.clock);
    await throttle.wait('https://one.example.com/');
    await throttle.wait('https://two.example.com/');
    expect(fake.sleeps).toEqual([]);
  });

  it('does not delay a request after enough time has passed (edge case)', async () => {
    const fake = fakeClock();
    const throttle = createThrottle(fake.clock);
    await throttle.wait('api.example.com');
    await fake.clock.sleep(600);
    await throttle.wait('api.example.com');
    expect(fake.sleeps).toEqual([600]);
  });

  it('queues concurrent callers behind each other (edge case)', async () => {
    const fake = fakeClock();
    const throttle = createThrottle(fake.clock);
    await Promise.all([
      throttle.wait('https://api.example.com/'),
      throttle.wait('https://api.example.com/'),
      throttle.wait('https://api.example.com/'),
    ]);
    expect(fake.time()).toBe(2000);
  });

  it('does not throttle local hosts (edge case)', async () => {
    const fake = fakeClock();
    const throttle = createThrottle(fake.clock);
    for (const target of [
      'http://localhost:9231/json',
      'http://127.0.0.1:9231/',
      'http://[::1]/',
    ]) {
      await throttle.wait(target);
      await throttle.wait(target);
    }
    expect(fake.sleeps).toEqual([]);
  });

  it('shortens the spacing with --max-rps 5 to 200 ms (acceptance)', async () => {
    const fake = fakeClock();
    const throttle = createThrottle(fake.clock);
    throttle.setMaxRps(5);
    await throttle.wait('https://api.example.com/');
    await throttle.wait('https://api.example.com/');
    expect(fake.sleeps).toEqual([200]);
  });

  it('compares host names case-insensitively (edge case)', async () => {
    const fake = fakeClock();
    const throttle = createThrottle(fake.clock);
    await throttle.wait('https://API.Example.com/');
    await throttle.wait('https://api.example.com/');
    expect(fake.sleeps).toEqual([500]);
  });
});

describe('hostOf and isLocalHost', () => {
  it('reads the hostname from a URL or a bare host name', () => {
    expect(hostOf('https://Api.Example.com:8443/x?y=1')).toBe('api.example.com');
    expect(hostOf('Api.Example.com')).toBe('api.example.com');
    expect(hostOf('localhost:3000')).toBe('localhost:3000');
  });

  it('recognizes only local hosts', () => {
    expect(isLocalHost('localhost')).toBe(true);
    expect(isLocalHost('127.0.0.1')).toBe(true);
    expect(isLocalHost('[::1]')).toBe(true);
    expect(isLocalHost('127.0.0.1.example.com')).toBe(false);
    expect(isLocalHost('example.com')).toBe(false);
  });
});

describe('--max-rps', () => {
  it('parses a positive number and removes the flag from argv (acceptance)', () => {
    expect(extractMaxRps(['--url', 'x', '--max-rps', '5', '--json'], fail)).toEqual({
      maxRps: 5,
      rest: ['--url', 'x', '--json'],
    });
  });

  it('keeps argv untouched when the flag is absent', () => {
    expect(extractMaxRps(['--url', 'x'], fail)).toEqual({
      maxRps: undefined,
      rest: ['--url', 'x'],
    });
  });

  it.each(['0', '-1', 'abc', '', 'Infinity'])('rejects %j (adversarial/invalid)', (value) => {
    expect(() => parseMaxRps(value, fail)).toThrow('--max-rps must be a number above 0');
  });

  it('rejects a missing value (adversarial/invalid)', () => {
    expect(() => extractMaxRps(['--max-rps'], fail)).toThrow('--max-rps needs a number above 0');
    expect(() => extractMaxRps(['--max-rps', '--json'], fail)).toThrow('--max-rps needs a number');
  });
});
