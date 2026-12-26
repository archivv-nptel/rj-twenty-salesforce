import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SCRIPT_PATH = resolve(
  __dirname,
  '../../../../../../../../scripts/ci/verify-pr-evidence.mjs',
);

const VALID_PR_BODY = `## Summary
- **Tracker Reference:** Part of #1 (R26-F01)

## Acceptance Evidence
| Layer | Deliverable | Result |
| --- | --- | --- |
| Layer 1 | TypeORM entities + SQL | PASS |

## Negative-Case & Before-Fix Proof
- 401 UNAUTHENTICATED on spoofed headers
- 403 TENANT_MISMATCH on cross-tenant access

## Exact Verification Commands & Results
- jest: 100% pass

## Mandatory Checklist
- [x] No volatile in-memory Map stores
- [x] No hardcoded secrets or spoofable headers
- [x] Dedicated Zod routes + slug aliases
- [x] Mounted interactive CRUD UI
- [x] Formatter and linter 0 errors
- [x] Strict typecheck 0 errors
- [x] Positive and negative tests 100% pass
- [x] Uses Part of #1 (no tracker auto-close)
`;

function runValidator(args: string[]): { ok: boolean; output: string } {
  try {
    const out = execFileSync(process.execPath, [SCRIPT_PATH, ...args], {
      encoding: 'utf8',
    });
    return { ok: true, output: out };
  } catch (err) {
    const stderr =
      err && typeof err === 'object' && 'stderr' in err
        ? String((err as { stderr?: unknown }).stderr ?? '')
        : String(err);
    return { ok: false, output: stderr };
  }
}

describe('scripts/ci/verify-pr-evidence.mjs (Fail-Closed CI Gate)', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'verify-pr-evidence-'));
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('retains the one-line catalog marker check for new messages, edited examples and executable changes', () => {
    const file = join(workDir, 'locale.diff');
    const serialize = (messages: Record<string, string[]>) =>
      '/*eslint-disable*/import type{Messages}from"@lingui/core";export const messages=JSON.parse(' +
      JSON.stringify(JSON.stringify(messages)) +
      ')as Messages;';
    const prior = { example: ['count(tasks, tasks.status == "TODO")'] };
    const check = (line: string) => {
      writeFileSync(
        file,
        [
          '+++ b/packages/twenty-front/src/locales/generated/en.ts',
          '-' + serialize(prior),
          '\\ No newline at end of file',
          '+' + line,
        ].join('\n'),
      );
      return runValidator(['--diff', file]).ok;
    };
    expect(check(serialize({ ...prior, refresh: ['Refresh'] }))).toBe(true);
    expect(check(serialize({ ...prior, newMessage: ['FIXME'] }))).toBe(false);
    expect(check(serialize({ example: ['TODO update this'] }))).toBe(false);
    expect(check(serialize(prior) + ' // TODO')).toBe(false);
    expect(check('export const example = "TODO"')).toBe(false);
  });

  it('passes valid PR body, clean diff, and 100% passing JSON test report', () => {
    const prFile = join(workDir, 'pr.md');
    const diffFile = join(workDir, 'clean.diff');
    const reportFile = join(workDir, 'report.json');

    writeFileSync(prFile, VALID_PR_BODY);
    writeFileSync(
      diffFile,
      [
        '+++ b/packages/twenty-server/src/engine/core-modules/r26-prod/feature.ts',
        '+export const ok = true;',
      ].join('\n'),
    );
    writeFileSync(
      reportFile,
      JSON.stringify({
        success: true,
        numTotalTests: 12,
        numPassedTests: 12,
        numFailedTests: 0,
        numPendingTests: 0,
        numTodoTests: 0,
        numFailedTestSuites: 0,
      }),
    );

    const res = runValidator([
      '--pr-body',
      prFile,
      '--diff',
      diffFile,
      '--test-report',
      reportFile,
    ]);
    expect(res.ok).toBe(true);
    expect(res.output).toContain('PR EVIDENCE VERIFICATION PASSED');
  });

  it('rejects Closes #1 / Fixes #2 auto-close keywords and unchecked checklist items', () => {
    const prFile = join(workDir, 'bad-pr.md');
    writeFileSync(
      prFile,
      VALID_PR_BODY.replace('Part of #1', 'Closes #1').replace(
        '- [x] Strict typecheck 0 errors',
        '- [ ] Strict typecheck 0 errors',
      ),
    );
    const res = runValidator(['--pr-body', prFile]);
    expect(res.ok).toBe(false);
    expect(res.output).toContain('Forbidden auto-close keyword');
    expect(res.output).toContain('unchecked checklist');
  });

  it('rejects spoofable headers, toy FNV-1a/MD5 hashes, .skip tests, and continue-on-error', () => {
    const diffFile = join(workDir, 'bad.diff');
    writeFileSync(
      diffFile,
      [
        '+++ b/.github/workflows/ci-test.yml',
        '+      continue-on-error: true',
        '+++ b/packages/twenty-server/src/engine/core-modules/r26-prod/handler.ts',
        "+const roles = req.headers['x-actor-roles'];",
        "+const seal = createHash('md5').update('x').digest('hex');",
        '+++ b/packages/twenty-server/src/engine/core-modules/r26-prod/__tests__/x.spec.ts',
        "+it.skip('bypassed test', () => {});",
      ].join('\n'),
    );
    const res = runValidator(['--diff', diffFile]);
    expect(res.ok).toBe(false);
    expect(res.output).toContain('continue-on-error');
    expect(res.output).toContain('spoofable');
    expect(res.output).toContain('non-cryptographic');
    expect(res.output).toContain('.skip / .only');
  });

  it('rejects empty (0 tests), failing, or skipped JSON test reports', () => {
    const emptyFile = join(workDir, 'empty.json');
    writeFileSync(
      emptyFile,
      JSON.stringify({
        success: true,
        numTotalTests: 0,
        numPassedTests: 0,
        numFailedTests: 0,
        numPendingTests: 0,
        numFailedTestSuites: 0,
      }),
    );
    expect(runValidator(['--test-report', emptyFile]).ok).toBe(false);

    const skippedFile = join(workDir, 'skipped.json');
    writeFileSync(
      skippedFile,
      JSON.stringify({
        success: true,
        numTotalTests: 5,
        numPassedTests: 4,
        numFailedTests: 0,
        numPendingTests: 1,
        numFailedTestSuites: 0,
      }),
    );
    expect(runValidator(['--test-report', skippedFile]).ok).toBe(false);
  });
});
