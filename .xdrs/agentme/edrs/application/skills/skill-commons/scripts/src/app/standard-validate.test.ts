import { actionsFile, finding, findingsFile } from './standard-fixtures_mock';
import {
  attributePaths,
  formatIssue,
  shapeProblem,
  validateStandardFile,
} from './standard-validate';

describe('validateStandardFile', () => {
  it('accepts a file built by the library (acceptance)', () => {
    const result = validateStandardFile(findingsFile(), 'findings.json', 'findings');
    expect(result.ok).toBe(true);
  });

  it('names file, record key and attribute path when an attribute is not explained (acceptance)', () => {
    const file = findingsFile();
    const broken = { ...file, field_meta: {} };
    const result = validateStandardFile(broken, 'findings.json');
    expect(result.ok).toBe(false);
    const messages = result.ok ? [] : result.issues.map((issue) => formatIssue(issue));
    expect(messages).toContain(
      'findings.json: record f1: attribute severity: is not explained by field_meta (add meaning and sensitive)',
    );
  });

  it('halts on another schema_version and names the version', () => {
    const result = validateStandardFile({ ...findingsFile(), schema_version: 2 }, 'f.json');
    expect(result).toMatchObject({ ok: false, halt: true });
    expect(JSON.stringify(result)).toContain('2');
  });

  it('rejects a wrong kind, a duplicate key and a missing title', () => {
    const duplicate = findingsFile([finding('f1'), finding('f1'), { key: 'f3' } as never]);
    const result = validateStandardFile(duplicate, 'f.json', 'actions');
    const text = result.ok ? '' : result.issues.map((issue) => formatIssue(issue)).join('\n');
    expect(text).toContain('kind');
    expect(text).toContain('used by another record');
    expect(text).toContain('title');
  });

  it('requires every action to list the findings it closes', () => {
    const file = actionsFile();
    const broken = { ...file, records: [{ key: 'a', title: 'A', findings: [] }] };
    const result = validateStandardFile(broken, 'a.json', 'actions');
    expect(result.ok).toBe(false);
  });

  it('flags a value outside a fixed enum', () => {
    const file = findingsFile([finding('f1', { severity: 'urgent' as never })]);
    const result = validateStandardFile(file, 'f.json');
    const text = result.ok ? '' : result.issues.map((issue) => formatIssue(issue)).join('\n');
    expect(text).toContain('severity');
  });

  it('reports a required attribute that a record lacks', () => {
    const file = { ...findingsFile(), required: ['key', 'title', 'resource'] };
    const result = validateStandardFile(file, 'f.json');
    const text = result.ok ? '' : result.issues.map((issue) => formatIssue(issue)).join('\n');
    expect(text).toContain('attribute resource: is required by this file but missing');
  });

  it('checks every part of the envelope and of field_meta', () => {
    const file = findingsFile();
    const broken = {
      ...file,
      generator: '',
      generated_at: 'yesterday',
      scope: [],
      required: [1],
      warnings: [1],
      records: {},
      field_meta: {
        a: 'x',
        b: { meaning: '', sensitive: false },
        c: { meaning: 'word '.repeat(25), sensitive: false },
        d: { meaning: 'Fine', sensitive: 'no' },
      },
    };
    const result = validateStandardFile(broken, 'f.json');
    const text = result.ok ? '' : result.issues.map((issue) => formatIssue(issue)).join('\n');
    for (const part of [
      'generator',
      'generated_at',
      'scope',
      'required',
      'warnings',
      'records',
      'field_meta.a',
      'field_meta.b',
      'field_meta.c',
      'field_meta.d',
    ]) {
      expect(text).toContain(part);
    }
    expect(validateStandardFile({ ...file, kind: 'other' }, 'f.json').ok).toBe(false);
    expect(validateStandardFile({ ...file, field_meta: 1 }, 'f.json').ok).toBe(false);
  });

  it('checks the items of the findings of an action and a non-object record', () => {
    const file = actionsFile();
    const broken = {
      ...file,
      records: ['x', { key: 'a', title: 'A', findings: [{ producer: 'p' }] }],
    };
    const result = validateStandardFile(broken, 'a.json');
    const text = result.ok ? '' : result.issues.map((issue) => formatIssue(issue)).join('\n');
    expect(text).toContain('records[0]: must be an object');
    expect(text).toContain('each item must be { producer, key }');
  });

  it('rejects something that is not an object', () => {
    expect(validateStandardFile([], 'f.json')).toMatchObject({ ok: false, halt: false });
  });
});

describe('attributePaths', () => {
  it('lists nested paths with [] for list items', () => {
    expect(attributePaths({ a: [{ b: 1 }], c: 'x' }, '')).toEqual(['a', 'a[].b', 'c']);
  });
});

describe('shapeProblem', () => {
  it('checks the shapes of the vocabulary', () => {
    expect(shapeProblem('a', 'string')).toBeUndefined();
    expect(shapeProblem(1, 'string')).toBeDefined();
    expect(shapeProblem(1.5, 'integer')).toBeDefined();
    expect(shapeProblem(true, 'boolean')).toBeUndefined();
    expect(shapeProblem('x', { enum: ['x', 'y'] })).toBeUndefined();
    expect(shapeProblem('z', { enum: ['x', 'y'] })).toContain('x');
    expect(shapeProblem('2026-05-01', 'date')).toBeUndefined();
    expect(shapeProblem('May', 'date')).toContain('ISO date');
    expect(shapeProblem(3, 'string-or-number')).toBeUndefined();
    expect(shapeProblem(-1, 'number')).toContain('non-negative');
    expect(shapeProblem(['a'], 'strings')).toBeUndefined();
    expect(shapeProblem([1], 'strings')).toContain('list of strings');
    expect(shapeProblem([{}], 'objects')).toBeUndefined();
    expect(shapeProblem(null, 'object')).toContain('null');
    expect(shapeProblem([], 'object')).toContain('a list');
    expect(shapeProblem({}, 'string')).toContain('an object');
  });
});
