import { buildFieldMeta, buildStandardFile } from './standard-build';

describe('buildStandardFile', () => {
  it('fills field_meta from the vocabulary and takes extra attributes from the producer (acceptance)', () => {
    const file = buildStandardFile({
      kind: 'findings',
      generator: 'p',
      records: [{ key: 'f1', title: 'F1', severity: 'high', custom: 1 }],
      fieldMeta: { custom: { meaning: 'A producer value', sensitive: false } },
    });
    expect(file.field_meta.severity).toMatchObject({ sensitive: false });
    expect(file.field_meta.custom.meaning).toBe('A producer value');
    expect(file.schema_version).toBe(1);
    expect(file.required).toEqual(['key', 'title']);
  });

  it('refuses an attribute that nobody explained', () => {
    expect(() => buildFieldMeta('findings', [{ key: 'f1', title: 'F1', mystery: true }])).toThrow(
      /mystery/,
    );
  });
});
