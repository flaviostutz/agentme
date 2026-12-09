import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createKeychain } from './keychain';

const fakeBin = (script: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kc-'));
  const file = path.join(dir, 'fake-keychain');
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o755);
  return file;
};

describe('createKeychain', () => {
  it('returns the stored key and caches it', () => {
    const bin = fakeBin(
      '[ "$1 $2 $3" = "get get-openalex-contents api-key" ] && echo "  key123  "',
    );
    const keychain = createKeychain({ OPENALEX_KEYCHAIN_BIN: bin });
    expect(keychain.apiKey()).toBe('key123');
    expect(keychain.apiKey()).toBe('key123');
  });

  it('runs keyless when the key is missing or malformed', () => {
    expect(createKeychain({ OPENALEX_KEYCHAIN_BIN: fakeBin('exit 1') }).apiKey()).toBeUndefined();
    expect(
      createKeychain({ OPENALEX_KEYCHAIN_BIN: fakeBin('echo "two words"') }).apiKey(),
    ).toBeUndefined();
    expect(createKeychain({ OPENALEX_KEYCHAIN_BIN: fakeBin('true') }).apiKey()).toBeUndefined();
  });

  it('skips the keychain when OPENALEX_NO_KEY=1', () => {
    const keychain = createKeychain({
      OPENALEX_NO_KEY: '1',
      OPENALEX_KEYCHAIN_BIN: fakeBin('echo key'),
    });
    expect(keychain.apiKey()).toBeUndefined();
    expect(keychain.apiKey()).toBeUndefined();
  });
});
