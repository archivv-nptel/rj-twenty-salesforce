#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const REQUIRED_PR_SECTIONS = [
  '## Summary',
  '## Acceptance Evidence',
  '## Negative-Case & Before-Fix Proof',
  '## Exact Verification Commands & Results',
  '## Mandatory Checklist',
];

const MASTER_TRACKER_AUTOCLOSE_RE =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(?:1|2)\b/i;

const FORBIDDEN_SKIP_OR_ONLY_RE = /\b(?:it|test|describe)\.(?:skip|only)\s*\(/;

const FORBIDDEN_CONTINUE_ON_ERROR_RE = /continue-on-error\s*:\s*true\b/i;

const FORBIDDEN_TODO_RE = /\b(?:TODO|FIXME)\b/;

const FORBIDDEN_SPOOFABLE_HEADER_RE =
  /(?:headers|req\.header|getHeader)[^\n]{0,80}['"`](?:x-actor-roles|x-actor-permissions|x-actor-id)['"`]/i;

const FORBIDDEN_TOY_HASH_RE =
  /\b(?:fnv1a|2166136261|16777619|createHash\(\s*['"]md5['"]\s*\))/i;

const isTestOrPolicyFile = (filePath) =>
  /(?:__tests__|\.spec\.|\.test\.|verify-pr-evidence|docs\/engineering\/|pull_request_template|standing-guide-issue|(?:^|\/)(?:CLAUDE|CONTRIBUTING)\.md$)/.test(
    filePath,
  );

export function validatePrBody(body) {
  const errors = [];
  if (typeof body !== 'string' || body.trim().length === 0) {
    return { passed: false, errors: ['PR body is missing or empty'] };
  }

  for (const section of REQUIRED_PR_SECTIONS) {
    if (!body.includes(section)) {
      errors.push(`Missing required PR template section: "${section}"`);
    }
  }

  if (MASTER_TRACKER_AUTOCLOSE_RE.test(body)) {
    errors.push(
      'Forbidden auto-close keyword (Closes/Fixes/Resolves) targeting master tracker #1 or #2; use "Part of #<tracker>" instead',
    );
  }

  const uncheckedMatches = body.match(/^\s*-\s*\[\s\]\s+.+$/gm) || [];
  if (uncheckedMatches.length > 0) {
    errors.push(
      `Found ${uncheckedMatches.length} unchecked checklist item(s) in PR body`,
    );
  }

  const checkedMatches = body.match(/^\s*-\s*\[[xX]\]\s+.+$/gm) || [];
  if (checkedMatches.length < 8) {
    errors.push(
      `Expected at least 8 checked checklist items in PR body, found ${checkedMatches.length}`,
    );
  }

  const negSectionIndex = body.indexOf('## Negative-Case & Before-Fix Proof');
  if (negSectionIndex !== -1) {
    const rest = body.slice(negSectionIndex);
    const nextHeading = rest.indexOf('\n## ', 1);
    const negBlock = nextHeading === -1 ? rest : rest.slice(0, nextHeading);
    if (
      !/\b(?:400|401|403|409|429|reject|fail|denied|before-fix)\b/i.test(
        negBlock,
      )
    ) {
      errors.push(
        'Negative-Case & Before-Fix Proof section must document concrete negative test outcomes (e.g., 401/403/400/409/429)',
      );
    }
  }

  return { passed: errors.length === 0, errors };
}

// Lingui writes the entire message dictionary on one line. Compare entries
// so an unchanged task status in a formula example is not reported as new.
// Only accept the exact data-only generator output. Never evaluate the diff.
function parseLinguiDictionary(line) {
  const start =
    '/*eslint-disable*/import type{Messages}from"@lingui/core";export const messages=JSON.parse(';
  const end = ')as Messages;';
  if (!line.startsWith(start) || !line.endsWith(end)) {
    return null;
  }
  try {
    const dictionary = JSON.parse(
      JSON.parse(line.slice(start.length, -end.length)),
    );
    if (
      dictionary &&
      typeof dictionary === 'object' &&
      !Array.isArray(dictionary)
    ) {
      return dictionary;
    }
  } catch {
    // Reject noncanonical source and let the regular line checks handle it.
    return null;
  }
  return null;
}

function hasNewMarker(path, added, precedingLine) {
  if (!FORBIDDEN_TODO_RE.test(added)) {
    return false;
  }
  if (
    !/^packages\/twenty-front\/src\/locales\/generated\/[a-zA-Z-]+\.ts$/.test(
      path,
    ) ||
    !precedingLine?.startsWith('-')
  ) {
    return true;
  }
  const oldCatalog = parseLinguiDictionary(precedingLine.slice(1));
  const nextCatalog = parseLinguiDictionary(added);
  if (!oldCatalog || !nextCatalog) {
    return true;
  }
  return Object.entries(nextCatalog).some(
    ([id, message]) =>
      (!Object.hasOwn(oldCatalog, id) ||
        JSON.stringify(message) !== JSON.stringify(oldCatalog[id])) &&
      FORBIDDEN_TODO_RE.test(JSON.stringify([id, message])),
  );
}

export function validateDiff(diffText) {
  const errors = [];
  if (typeof diffText !== 'string') {
    return { passed: false, errors: ['Diff content is missing'] };
  }

  let currentFile = '';
  const lines = diffText.split('\n');

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith('+++ b/')) {
      currentFile = line.slice(6).trim();
      continue;
    }
    if (!line.startsWith('+') || line.startsWith('+++')) {
      continue;
    }
    const added = line.slice(1);

    if (
      currentFile.startsWith('.github/workflows/') &&
      FORBIDDEN_CONTINUE_ON_ERROR_RE.test(added)
    ) {
      errors.push(
        `${currentFile}: Forbidden "continue-on-error: true" in workflow`,
      );
    }

    if (isTestOrPolicyFile(currentFile)) {
      if (
        !currentFile.includes('verify-pr-evidence') &&
        FORBIDDEN_SKIP_OR_ONLY_RE.test(added)
      ) {
        errors.push(
          `${currentFile}: Forbidden test bypass (.skip / .only) in added line`,
        );
      }
      continue;
    }

    if (FORBIDDEN_SKIP_OR_ONLY_RE.test(added)) {
      errors.push(
        `${currentFile}: Forbidden test bypass (.skip / .only) in added line`,
      );
    }

    const previous =
      lines[i - 1] === '\\ No newline at end of file'
        ? lines[i - 2]
        : lines[i - 1];
    if (hasNewMarker(currentFile, added, previous)) {
      errors.push(`${currentFile}: Unresolved TODO/FIXME in added source line`);
    }

    if (
      !currentFile.includes('r26-prod-auth.guard') &&
      FORBIDDEN_SPOOFABLE_HEADER_RE.test(added)
    ) {
      errors.push(
        `${currentFile}: Forbidden raw spoofable identity/role header read in handler`,
      );
    }

    if (FORBIDDEN_TOY_HASH_RE.test(added)) {
      errors.push(
        `${currentFile}: Forbidden non-cryptographic placeholder hash (FNV-1a / MD5)`,
      );
    }
  }

  return { passed: errors.length === 0, errors };
}

export function validateTestReport(reportJsonText) {
  const errors = [];
  let report;
  try {
    report = JSON.parse(reportJsonText);
  } catch (err) {
    return {
      passed: false,
      errors: [
        `Invalid JSON test report: ${err instanceof Error ? err.message : String(err)}`,
      ],
    };
  }

  const totalTests = Number(report?.numTotalTests ?? 0);
  const failedTests = Number(report?.numFailedTests ?? 0);
  const pendingTests = Number(report?.numPendingTests ?? 0);
  const todoTests = Number(report?.numTodoTests ?? 0);
  const failedSuites = Number(report?.numFailedTestSuites ?? 0);
  const success = Boolean(report?.success);

  if (!Number.isFinite(totalTests) || totalTests <= 0) {
    errors.push('Test report contains 0 tests (empty suite is rejected)');
  }
  if (!success || failedTests > 0 || failedSuites > 0) {
    errors.push(
      `Test report indicates failure (success=${success}, failedTests=${failedTests}, failedSuites=${failedSuites})`,
    );
  }
  if (pendingTests > 0 || todoTests > 0) {
    errors.push(
      `Test report contains skipped/todo tests (pending=${pendingTests}, todo=${todoTests})`,
    );
  }

  return {
    passed: errors.length === 0,
    errors,
    summary: {
      totalTests,
      passedTests: Number(report?.numPassedTests ?? 0),
      failedTests,
      pendingTests,
    },
  };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--pr-body' && argv[i + 1]) {
      args.prBody = argv[i + 1];
      i += 1;
    } else if (token === '--diff' && argv[i + 1]) {
      args.diff = argv[i + 1];
      i += 1;
    } else if (token === '--test-report' && argv[i + 1]) {
      args.testReport = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.prBody && !args.diff && !args.testReport) {
    console.error(
      'Usage: node scripts/ci/verify-pr-evidence.mjs [--pr-body <file>] [--diff <file>] [--test-report <file>]',
    );
    process.exit(2);
  }

  const allErrors = [];

  if (args.prBody) {
    const res = validatePrBody(readFileSync(args.prBody, 'utf8'));
    if (!res.passed) {
      allErrors.push(...res.errors.map((e) => `[pr-body] ${e}`));
    }
  }

  if (args.diff) {
    const res = validateDiff(readFileSync(args.diff, 'utf8'));
    if (!res.passed) {
      allErrors.push(...res.errors.map((e) => `[diff] ${e}`));
    }
  }

  if (args.testReport) {
    const res = validateTestReport(readFileSync(args.testReport, 'utf8'));
    if (!res.passed) {
      allErrors.push(...res.errors.map((e) => `[test-report] ${e}`));
    } else {
      console.log(
        `[test-report] PASSED (${res.summary.passedTests}/${res.summary.totalTests} tests, 0 failed, 0 skipped)`,
      );
    }
  }

  if (allErrors.length > 0) {
    console.error('PR EVIDENCE VERIFICATION FAILED:');
    for (const err of allErrors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log('PR EVIDENCE VERIFICATION PASSED');
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  main();
}
