import { sectionOf } from './report-body';

const REPORT = [
  '# Plan',
  '',
  '### 🔴 1 - First \\(one\\)',
  '',
  '- **Target date:** 2026-11-16 [policy](/abs/501.md#L24)',
  '',
  '```',
  '### not a heading',
  '```',
  '',
  '| Finding |',
  '| --- |',
  '| [AVIT1](https://snow.example.invalid/a?sys_id=1) |',
  '- File: [x.txt](../../x.txt)',
  '',
  '### 🔵 2 - Second',
  '',
  'Body two',
].join('\n');

describe('sectionOf', () => {
  it('takes the section of the position, keeps web links and drops local ones', () => {
    const body = sectionOf(REPORT, 1, { title: 'First (one)' });
    expect(body).toContain('### not a heading');
    expect(body).toContain('[AVIT1](https://snow.example.invalid/a?sys_id=1)');
    expect(body).toContain('Target date:** 2026-11-16 policy');
    expect(body).toContain('- File: x.txt');
    expect(body).not.toContain('Body two');
    expect(body).not.toContain('/abs/');
  });

  it('reads the last section to the end', () => {
    expect(sectionOf(REPORT, 2, { title: 'Second' })).toBe('Body two');
  });

  it('finds nothing when the title of that position differs', () => {
    expect(sectionOf(REPORT, 2, { title: 'Other' })).toBeUndefined();
    expect(sectionOf(REPORT, 3, { title: 'Second' })).toBeUndefined();
  });
});
