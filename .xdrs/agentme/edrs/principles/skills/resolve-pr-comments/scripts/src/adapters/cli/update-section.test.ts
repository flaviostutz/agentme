import { Io, run } from './update-section';

const FIXTURE = `# PR #482

Some raw PR summary text.

### Contributor offers to help
id: issue-comment/111
status: open
source: (PR conversation)
comment-raw: |
  Thanks for this PR!

  Happy to help test it.
replies-raw:
possible-follow-ups:
  - reply thanking them
action:
resolve-on-apply: false
pending-reply: none
reply-draft: |

### Naming taxonomy question
id: review-comment/222
status: open
source: [lib/src/foo.ts:10-10](../lib/src/foo.ts#L10-L10)
author-raw: octocat
suggested-fix: |
  const value = compute();
suggested-fix-assessment: accept-as-is
criticality: medium
automation-suggestion: fully-auto
comment-raw: |
  Shall we rename this?
replies-raw:
possible-follow-ups:
  - "fix: rename for consistency"
  - "mark won't-fix: keep current naming"
similar-to:
  - review-comment/333
action: fix
resolve-on-apply: true
pending-reply: drafted
reply-draft: |
  Renamed as suggested. (resolve-pr-comments - guided)
`;

const FILE = '/work/review-pr-482.md';

interface World {
  readonly run: (
    args: readonly string[],
    stdin?: string,
  ) => { status: number; stdout: string; stderr: string };
  readonly content: () => string;
}

// In-memory file system and stdio, so the CLI runs without touching the disk.
const world = (initial: string | null = FIXTURE): World => {
  const files = new Map<string, string>(initial === null ? [] : [[FILE, initial]]);
  return {
    content: () => files.get(FILE) ?? '',
    run: (args, stdin = '') => {
      const out: string[] = [];
      const err: string[] = [];
      const io: Io = {
        exists: (file) => files.has(file),
        read: (file) => files.get(file) ?? '',
        write: (file, text) => {
          files.set(file, text);
        },
        stdin: () => stdin,
        out: (text) => out.push(`${text}\n`),
        err: (text) => err.push(`${text}\n`),
      };
      return { status: run(args, io), stdout: out.join(''), stderr: err.join('') };
    },
  };
};

describe('update-section', () => {
  it('list renders one bullet block per section, not tab-aligned columns', () => {
    const w = world();
    const { status, stdout } = w.run(['list', FILE]);
    expect(status).toBe(0);
    expect(stdout.includes('\t')).toBe(false);
    expect(stdout).toMatch(/- id: issue-comment\/111/);
    expect(stdout).toMatch(/^ {2}title: Contributor offers to help$/m);
    expect(stdout).toMatch(/^ {2}status: open$/m);
    expect(stdout).toMatch(/- id: review-comment\/222/);
    expect(stdout).toMatch(/^ {2}author-raw: octocat$/m);
    expect(stdout).toMatch(/^ {2}criticality: medium$/m);
    expect(stdout).toMatch(/^ {2}automation-suggestion: fully-auto$/m);
    expect(stdout).toMatch(/^ {2}action: fix$/m);
    expect(stdout).toMatch(/^ {2}pending-reply: drafted$/m);
    expect(stdout).toMatch(/^ {2}similar-to: review-comment\/333$/m);
  });

  it('list --json renders one JSON object per section with the same fields', () => {
    const w = world();
    const { status, stdout } = w.run(['list', FILE, '--json']);
    expect(status).toBe(0);
    const rows = JSON.parse(stdout);
    expect(rows.length).toBe(2);
    expect(rows[0].id).toBe('issue-comment/111');
    expect(rows[0].title).toBe('Contributor offers to help');
    expect(rows[1].id).toBe('review-comment/222');
    expect(rows[1]['author-raw']).toBe('octocat');
    expect(rows[1].criticality).toBe('medium');
    expect(rows[1]['automation-suggestion']).toBe('fully-auto');
    expect(rows[1].action).toBe('fix');
    expect(rows[1]['pending-reply']).toBe('drafted');
    expect(rows[1]['similar-to']).toBe('review-comment/333');
  });

  it('get --joined rejoins wrapped block lines and keeps paragraph breaks', () => {
    const wrapped = FIXTURE.replace(
      'reply-draft: |\n\n### Naming',
      'reply-draft: |\n  Thanks, this is a long\n  wrapped reply.\n\n  Second paragraph.\n\n### Naming',
    );
    const w = world(wrapped);
    const { status, stdout } = w.run(['get', FILE, 'issue-comment/111', 'reply-draft', '--joined']);
    expect(status).toBe(0);
    expect(stdout).toBe('Thanks, this is a long wrapped reply.\n\nSecond paragraph.\n');
    const raw = w.run(['get', FILE, 'issue-comment/111', 'reply-draft']);
    expect(raw.stdout).toMatch(/long\nwrapped/);
  });

  it('get returns a scalar field value', () => {
    const w = world();
    const { status, stdout } = w.run(['get', FILE, 'review-comment/222', 'status']);
    expect(status).toBe(0);
    expect(stdout.trim()).toBe('open');
  });

  it('get returns a block field value with blank lines preserved', () => {
    const w = world();
    const { status, stdout } = w.run(['get', FILE, 'issue-comment/111', 'comment-raw']);
    expect(status).toBe(0);
    expect(stdout).toBe('Thanks for this PR!\n\nHappy to help test it.\n');
  });

  it('get returns a list field with dash prefixes stripped', () => {
    const w = world();
    const { status, stdout } = w.run(['get', FILE, 'review-comment/222', 'possible-follow-ups']);
    expect(status).toBe(0);
    expect(stdout).toBe('"fix: rename for consistency"\n"mark won\'t-fix: keep current naming"\n');
  });

  it('get returns the suggested-fix block field extracted for a comment', () => {
    const w = world();
    const { status, stdout } = w.run(['get', FILE, 'review-comment/222', 'suggested-fix']);
    expect(status).toBe(0);
    expect(stdout).toBe('const value = compute();\n');
  });

  it('get returns the suggested-fix-assessment scalar field', () => {
    const w = world();
    const { status, stdout } = w.run([
      'get',
      FILE,
      'review-comment/222',
      'suggested-fix-assessment',
    ]);
    expect(status).toBe(0);
    expect(stdout.trim()).toBe('accept-as-is');
  });

  it('set updates only the targeted scalar field, leaving the rest of the file untouched', () => {
    const w = world();
    const before = w.content();
    const { status } = w.run(['set', FILE, 'issue-comment/111', 'action', 'reply']);
    expect(status).toBe(0);
    const after = w.content();
    expect(after).toBe(
      before.replace(
        'action:\nresolve-on-apply: false\npending-reply: none',
        'action: reply\nresolve-on-apply: false\npending-reply: none',
      ),
    );
  });

  it('set with an empty value clears a scalar field to "field:" with no trailing space', () => {
    const w = world();
    w.run(['set', FILE, 'review-comment/222', 'action', '']);
    const { stdout } = w.run(['get', FILE, 'review-comment/222', 'action']);
    expect(stdout.trim()).toBe('');
    expect(w.content()).toMatch(/^action:$/m);
  });

  it('set-block replaces block content from stdin, preserving a blank line in the middle', () => {
    const w = world();
    const { status } = w.run(
      ['set-block', FILE, 'issue-comment/111', 'reply-draft'],
      'Line one.\n\nLine two.\n',
    );
    expect(status).toBe(0);
    const { stdout } = w.run(['get', FILE, 'issue-comment/111', 'reply-draft']);
    expect(stdout).toBe('Line one.\n\nLine two.\n');
  });

  it('set-list replaces list content from stdin, skipping blank lines', () => {
    const w = world();
    const { status } = w.run(
      ['set-list', FILE, 'issue-comment/111', 'possible-follow-ups'],
      'item one\n\nitem two\n',
    );
    expect(status).toBe(0);
    const { stdout } = w.run(['get', FILE, 'issue-comment/111', 'possible-follow-ups']);
    expect(stdout).toBe('item one\nitem two\n');
  });

  it('set-block replaces suggested-fix content, preserving multi-line code', () => {
    const w = world();
    const { status } = w.run(
      ['set-block', FILE, 'review-comment/222', 'suggested-fix'],
      'const value = 42;\nconst other = 1;\n',
    );
    expect(status).toBe(0);
    const { stdout } = w.run(['get', FILE, 'review-comment/222', 'suggested-fix']);
    expect(stdout).toBe('const value = 42;\nconst other = 1;\n');
  });

  it('set updates the suggested-fix-assessment scalar field', () => {
    const w = world();
    const { status } = w.run([
      'set',
      FILE,
      'review-comment/222',
      'suggested-fix-assessment',
      'evolve-with-changes',
    ]);
    expect(status).toBe(0);
    const { stdout } = w.run(['get', FILE, 'review-comment/222', 'suggested-fix-assessment']);
    expect(stdout.trim()).toBe('evolve-with-changes');
  });

  it('preserves absence of a trailing newline on the original file', () => {
    const w = world(FIXTURE.replace(/\n$/, ''));
    w.run(['set', FILE, 'issue-comment/111', 'action', 'reply']);
    expect(w.content().endsWith('\n')).toBe(false);
  });

  it('get on an unknown id fails with a clear error', () => {
    const w = world();
    const { status, stderr } = w.run(['get', FILE, 'issue-comment/999', 'status']);
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/no section found with id: issue-comment\/999/);
  });

  it('get on an ambiguous id (duplicated in a malformed file) fails rather than guessing', () => {
    const w = world(
      FIXTURE + FIXTURE.replace('### Contributor offers to help', '### Duplicate section'),
    );
    const { status, stderr } = w.run(['get', FILE, 'issue-comment/111', 'status']);
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/ambiguous: 2 sections found with id: issue-comment\/111/);
  });

  it('set on a block-only field fails and points to set-block', () => {
    const w = world();
    const { status, stderr } = w.run(['set', FILE, 'issue-comment/111', 'reply-draft', 'oops']);
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/use set-block/);
  });

  it('set-block on a scalar-only field fails and points to set', () => {
    const w = world();
    const { status, stderr } = w.run(['set-block', FILE, 'issue-comment/111', 'action'], 'oops\n');
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/use set \(scalar\)/);
  });

  it('get/set support the automation-suggestion scalar field', () => {
    const w = world();
    const { stdout: before } = w.run(['get', FILE, 'review-comment/222', 'automation-suggestion']);
    expect(before.trim()).toBe('fully-auto');
    const { status } = w.run([
      'set',
      FILE,
      'review-comment/222',
      'automation-suggestion',
      'guided',
    ]);
    expect(status).toBe(0);
    const { stdout: after } = w.run(['get', FILE, 'review-comment/222', 'automation-suggestion']);
    expect(after.trim()).toBe('guided');
  });

  it('get/set-list support the similar-to list field', () => {
    const w = world();
    const { stdout: before } = w.run(['get', FILE, 'review-comment/222', 'similar-to']);
    expect(before).toBe('review-comment/333\n');
    const { status } = w.run(
      ['set-list', FILE, 'review-comment/222', 'similar-to'],
      'review-comment/333\nreview-comment/444\n',
    );
    expect(status).toBe(0);
    const { stdout: after } = w.run(['get', FILE, 'review-comment/222', 'similar-to']);
    expect(after).toBe('review-comment/333\nreview-comment/444\n');
  });

  it('init creates a new tracking file with the PR header and raw summary', () => {
    const w = world(null);
    const { status, stdout } = w.run(
      ['init', FILE, '999', 'https://github.com/acme/widget/pull/999', 'Adds', 'retry', 'logic'],
      'Raw PR body text.\n\nSecond paragraph.\n',
    );
    expect(status).toBe(0);
    expect(stdout.trim()).toBe('OK');
    const content = w.content();
    expect(content).toBe(
      '# PR #999\n\nhttps://github.com/acme/widget/pull/999\n\nRaw PR body text.\n\nSecond paragraph.\n\n**Summary**: Adds retry logic\n',
    );
  });

  it('init refuses to overwrite an existing file', () => {
    const w = world();
    const { status, stderr } = w.run(
      ['init', FILE, '999', 'https://example.com/pr/999', 'Some', 'summary'],
      'Raw body.\n',
    );
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/refusing to overwrite existing file/);
  });

  it('append-section adds a new section after the last one, separated by exactly one blank line', () => {
    const w = world();
    const appendedSection =
      '### New finding\nid: issue-comment/777\nstatus: open\nsource: (PR conversation)\ncomment-raw: |\n  A brand new comment.\nreplies-raw:\npossible-follow-ups:\naction:\nresolve-on-apply: false\npending-reply: none\nreply-draft: |\n';
    const { status } = w.run(['append-section', FILE], appendedSection);
    expect(status).toBe(0);
    const content = w.content();
    expect(content).toMatch(
      /\(resolve-pr-comments - guided\)\n\n### New finding\nid: issue-comment\/777/,
    );
    const { stdout } = w.run(['list', FILE]);
    expect(stdout).toMatch(/- id: issue-comment\/777/);
  });

  it('append-section fails when the id already exists', () => {
    const w = world();
    const { status, stderr } = w.run(
      ['append-section', FILE],
      '### Duplicate\nid: issue-comment/111\nstatus: open\n',
    );
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/a section with id "issue-comment\/111" already exists/);
  });

  it('append-section fails when the file does not exist', () => {
    const w = world(null);
    const { status, stderr } = w.run(['append-section', FILE], '### X\nid: a/1\n');
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/file does not exist/);
  });

  it('append-section fails when stdin is not a full section', () => {
    const w = world();
    const { status, stderr } = w.run(['append-section', FILE], 'not a section\nid: a/1\n');
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/must be a full section/);
  });

  it('append-section fails when stdin has no id: line', () => {
    const w = world();
    const { status, stderr } = w.run(['append-section', FILE], '### No id here\nstatus: open\n');
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/missing an "id:" line/);
  });

  it.each(['--help', '-h'])('prints usage with examples to stdout and exits 0 for %s', (flag) => {
    const w = world(null);
    const { status, stdout, stderr } = w.run([flag]);
    expect(status).toBe(0);
    expect(stdout).toMatch(/^Usage:/);
    expect(stdout).toMatch(/Examples:\n {2}update-section\.ts list /);
    expect(stderr).toBe('');
  });

  it('prints usage and exits 1 when no command is given', () => {
    const { status, stderr } = world(null).run([]);
    expect(status).toBe(1);
    expect(stderr).toMatch(/Usage:/);
  });

  it('fails with usage for an unknown command', () => {
    const w = world(FIXTURE);
    const { status, stderr } = w.run(['frobnicate', FILE]);
    expect(status).toBe(1);
    expect(stderr).toMatch(/Usage:/);
  });

  it('fails with usage when id or field is missing', () => {
    const w = world(FIXTURE);
    expect(w.run(['get', FILE, 'issue-comment/111']).status).toBe(1);
    expect(w.run(['init', FILE]).status).toBe(1);
  });

  it('set-list on a scalar field fails and points to set', () => {
    const w = world(FIXTURE);
    const { status, stderr } = w.run(['set-list', FILE, 'issue-comment/111', 'action'], 'x\n');
    expect(status).toBe(1);
    expect(stderr).toMatch(/use set \(scalar\)/);
  });

  it('get fails for a field missing from the section', () => {
    const w = world(FIXTURE);
    const { status, stderr } = w.run(['get', FILE, 'issue-comment/111', 'criticality']);
    expect(status).toBe(1);
    expect(stderr).toMatch(/not found in matched section/);
  });
});
