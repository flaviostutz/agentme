import { converterPrefix, extensionFor, MARKITDOWN_SPEC, runFulltextConvert } from './fulltext';
import type { ProcessResult } from './ports';
import { candidate, createWorld, putJson } from './world_mock';

const text = (count: number): string => Array.from({ length: count }, () => 'word').join(' ');
const pdfBytes = new TextEncoder().encode('%PDF-1.4 body');
const ok = (stdout = text(60)): ProcessResult => ({ code: 0, stdout, stderr: '' });

const miseWorld = (convert: ProcessResult = ok()): ReturnType<typeof createWorld> =>
  createWorld({
    download: () => ({
      status: 200,
      contentType: 'application/pdf',
      bytes: pdfBytes,
      tooLarge: false,
    }),
    proc: (_bin, args) => (args.includes('--version') ? ok('uvx 0.12') : convert),
  });

describe('extensionFor', () => {
  it('maps content types and sniffs PDFs', () => {
    expect(extensionFor('application/pdf; charset=binary', new Uint8Array())).toBe('.pdf');
    expect(extensionFor('application/octet-stream', pdfBytes)).toBe('.pdf');
    expect(extensionFor(undefined, new Uint8Array([1]))).toBeUndefined();
  });
});

describe('converterPrefix', () => {
  it('prefers MARKITDOWN_BIN, then mise, then uvx', () => {
    expect(converterPrefix(createWorld({ env: { MARKITDOWN_BIN: 'fake md' } }).deps)).toEqual([
      'fake',
      'md',
    ]);
    expect(converterPrefix(miseWorld().deps)).toEqual([
      'mise',
      'exec',
      '--',
      'uvx',
      '--from',
      MARKITDOWN_SPEC,
      'markitdown',
    ]);
    const uvxOnly = createWorld({
      proc: (bin) => (bin === 'uvx' ? ok() : { code: 127, stdout: '', stderr: '' }),
    });
    expect(converterPrefix(uvxOnly.deps)).toEqual(['uvx', '--from', MARKITDOWN_SPEC, 'markitdown']);
    expect(converterPrefix(createWorld().deps)).toBeUndefined();
  });
});

describe('runFulltextConvert', () => {
  it('downloads, converts and removes the temp file', async () => {
    const world = miseWorld();
    expect(
      await runFulltextConvert(['--url', 'https://x.org/p.pdf', '--out', 'work/p.md'], world.deps),
    ).toBe(0);
    expect(world.files.get('work/p.md')).toBe(text(60));
    expect(world.files.has('work/p.md.download.pdf')).toBe(false);
    expect(JSON.parse(world.stdout.join(''))).toEqual({
      status: 'ok',
      words: 60,
      out: 'work/p.md',
    });
    expect(world.procCalls.at(-1)?.at(-1)).toBe('work/p.md.download.pdf');
  });

  it('tries each open-access copy of a candidate until one converts', async () => {
    const world = createWorld({
      download: (url) =>
        url.includes('publisher')
          ? { status: 403, contentType: 'text/html', bytes: undefined, tooLarge: false }
          : { status: 200, contentType: 'application/pdf', bytes: pdfBytes, tooLarge: false },
      proc: (_bin, args) => (args.includes('--version') ? ok('uvx 0.12') : ok()),
    });
    world.dirs.add('run');
    putJson(world, 'run/data/candidates.json', [
      candidate({
        id: 'S3',
        oaUrls: ['https://publisher.org/p.pdf', 'https://repository.org/p.pdf'],
      }),
    ]);
    expect(
      await runFulltextConvert(['--run', 'run', '--id', 'S3', '--out', 'w/s3.md'], world.deps),
    ).toBe(0);
    expect(JSON.parse(world.stdout.join(''))).toMatchObject({
      status: 'ok',
      attempts: [
        { url: 'https://publisher.org/p.pdf', status: 'download-failed' },
        { url: 'https://repository.org/p.pdf', status: 'ok' },
      ],
    });
  });

  it('reports no-oa-url when no copy converts', async () => {
    const world = createWorld();
    world.dirs.add('run');
    putJson(world, 'run/data/candidates.json', [candidate({ id: 'S4' })]);
    expect(
      await runFulltextConvert(['--run', 'run', '--id', 'S4', '--out', 'w/s4.md'], world.deps),
    ).toBe(1);
    expect(JSON.parse(world.stdout.join(''))).toMatchObject({ status: 'no-oa-url', attempts: [] });
    await expect(
      runFulltextConvert(['--run', 'run', '--id', 'S9', '--out', 'w/s9.md'], world.deps),
    ).rejects.toThrow(/not found/);
  });

  it('converts a local file', async () => {
    const world = miseWorld();
    world.files.set('paper.PDF', 'x');
    expect(await runFulltextConvert(['--file', 'paper.PDF', '--out', 'o.md'], world.deps)).toBe(0);
  });

  it.each([
    [
      { status: 200, contentType: 'application/pdf', bytes: undefined, tooLarge: true },
      'too-large',
    ],
    [
      { status: 403, contentType: 'text/html', bytes: undefined, tooLarge: false },
      'download-failed',
    ],
    [
      { status: 200, contentType: 'image/png', bytes: new Uint8Array([1]), tooLarge: false },
      'unsupported',
    ],
  ])('reports download problems as %#', async (download, status) => {
    const world = createWorld({ download: () => download });
    expect(
      await runFulltextConvert(['--url', 'https://x.org/a', '--out', 'o.md'], world.deps),
    ).toBe(1);
    expect(JSON.parse(world.stdout.join(''))).toMatchObject({ status, out: null });
  });

  it('reports missing uvx with exit 4', async () => {
    const world = createWorld({
      download: () => ({
        status: 200,
        contentType: 'application/pdf',
        bytes: pdfBytes,
        tooLarge: false,
      }),
    });
    expect(
      await runFulltextConvert(['--url', 'https://x.org/a', '--out', 'o.md'], world.deps),
    ).toBe(4);
    expect(JSON.parse(world.stdout.join(''))).toMatchObject({ status: 'preflight-missing-uvx' });
  });

  it('reports conversion failures and scanned documents', async () => {
    const failing = miseWorld({ code: 1, stdout: '', stderr: 'boom' });
    expect(
      await runFulltextConvert(['--url', 'https://x.org/a', '--out', 'o.md'], failing.deps),
    ).toBe(1);
    expect(JSON.parse(failing.stdout.join(''))).toMatchObject({
      status: 'convert-failed',
      message: 'boom',
    });
    const scanned = miseWorld(ok('few words'));
    await runFulltextConvert(['--url', 'https://x.org/a', '--out', 'o.md'], scanned.deps);
    expect(JSON.parse(scanned.stdout.join(''))).toMatchObject({ status: 'empty-text', words: 2 });
  });

  it.each([
    [['--url', 'http://x.org/a', '--out', 'o.md'], /https/],
    [['--url', 'https://x.org/a', '--file', 'f', '--out', 'o.md'], /exactly one/],
    [['--url', 'https://x.org/a', '--out', 'o.txt'], /\.md/],
    [['--file', 'missing.pdf', '--out', 'o.md'], /not found/],
  ])('refuses %p', async (argv, pattern) => {
    await expect(runFulltextConvert(argv, createWorld().deps)).rejects.toThrow(pattern);
  });

  it('refuses unsupported local files without converting', async () => {
    const world = createWorld();
    world.files.set('pic.png', 'x');
    expect(await runFulltextConvert(['--file', 'pic.png', '--out', 'o.md'], world.deps)).toBe(1);
    expect(world.procCalls).toEqual([]);
  });
});
