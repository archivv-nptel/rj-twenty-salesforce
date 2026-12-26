import { randomBytes } from 'node:crypto';

import { requireFixtureDatabase } from 'src/engine/core-modules/r26-prod/testing/r26-feature-fixture';

describe('R26 feature fixture database boundary', () => {
  const name = 'r26_test_' + randomBytes(8).toString('hex');
  const database = new URL('postgresql://127.0.0.1:5432/' + name);
  database.username = name;
  database.password = randomBytes(24).toString('hex');

  it('accepts the isolated restricted login created by the PostgreSQL verifier', () => {
    expect(requireFixtureDatabase(database.href)).toBe(database.href);
    const local = new URL(database);
    local.hostname = 'localhost';
    expect(requireFixtureDatabase(local.href)).toBe(local.href);
  });

  it('rejects missing and malformed configuration without disclosing credentials', () => {
    for (const input of [
      undefined,
      '',
      'not-a-url',
      'postgres://localhost/core',
    ]) {
      expect(() => requireFixtureDatabase(input)).toThrow(
        'Run feature tests through verify-r26-postgres.ts with --jest',
      );
    }
  });

  it.each([
    ['protocol', 'filedb:'],
    ['username', 'postgres'],
    ['password', ''],
    ['hostname', 'db.example.org'],
    ['pathname', '/core'],
    ['search', '?host=db.example.org'],
    ['hash', '#override'],
  ] as const)('rejects a changed %s before connecting', (field, value) => {
    const changed = new URL(database);
    changed[field] = value;
    expect(changed.href === database.href).toBe(false);
    expect(() => requireFixtureDatabase(changed.href)).toThrow(
      'Run feature tests through verify-r26-postgres.ts with --jest',
    );
  });
});
