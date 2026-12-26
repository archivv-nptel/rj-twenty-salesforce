// One-time migration of the original split heads. Only the exact audited service/spec pairs are accepted.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../', import.meta.url));
const base = 'src/engine/core-modules/r26-prod';
const src = path.join(root, 'packages/twenty-server', base);
const sources = JSON.parse(
  fs.readFileSync(new URL('./split-sources.json', import.meta.url), 'utf8'),
);
const args = process.argv.slice(2);
if (
  args.some(
    (a) =>
      !['--write', '--register'].includes(a) &&
      !/^F(0[1-9]|[1-7][0-9]|80)$/.test(a),
  )
)
  throw new Error(
    'Usage: node scripts/r26/migrate-stack.mjs [F01 ... F80] [--register] [--write]',
  );
const selected = new Set(args.filter((a) => a.startsWith('F')));
const staged = new Map();
for (const [feature, files] of Object.entries(sources)) {
  if (selected.size && !selected.has(feature)) continue;
  const present = Object.keys(files).filter((file) =>
    fs.existsSync(path.join(src, file)),
  );
  if (!present.length && !selected.has(feature)) continue;
  if (present.length !== 3)
    throw new Error('Expected service, controller and test for ' + feature);
  for (const file of present) {
    const absolute = path.join(src, file);
    if (fs.realpathSync(absolute) !== absolute)
      throw new Error('Unexpected path ' + file);
    const original = fs.readFileSync(absolute, 'utf8');
    if (createHash('sha256').update(original).digest('hex') !== files[file])
      throw new Error(
        'Source differs from audited split. Review manually: ' + file,
      );
    if (file.endsWith('.controller.ts')) continue;
    const transformed = cleanUnused(file, adapt(file, original));
    if (
      transformed === original ||
      ts.createSourceFile(file, transformed, ts.ScriptTarget.Latest)
        .parseDiagnostics.length > 0
    )
      throw new Error('Check transformation of ' + file);
    staged.set(absolute, { original, transformed });
  }
}
console.log('Validated ' + staged.size / 2 + ' feature pairs.');

// Wire only explicitly selected and checksum-verified features. Detect stale or duplicate registration before writing.
if (args.includes('--register')) {
  if (!selected.size) throw new Error('Select the feature codes to register');
  const file = path.join(src, 'r26-foundation.module.ts');
  const original = fs.readFileSync(file, 'utf8');
  if (fs.realpathSync(file) !== file) throw new Error('Unexpected module path');
  const module = ts.createSourceFile(
    file,
    original,
    ts.ScriptTarget.Latest,
    true,
  );
  const names = { service: [], controller: [] };
  const imports = [];
  for (const feature of selected) {
    const targets = Object.keys(sources[feature]);
    for (const kind of ['controller', 'service']) {
      const relative = targets.find((f) => f.endsWith('.' + kind + '.ts'));
      const code = fs.readFileSync(path.join(src, relative), 'utf8');
      const cls = ts
        .createSourceFile(relative, code, ts.ScriptTarget.Latest, true)
        .statements.find(
          (s) =>
            ts.isClassDeclaration(s) &&
            s.name?.text.startsWith('R26' + feature),
        );
      const name = cls?.name?.text;
      if (!name || original.includes(name))
        throw new Error('Check registry entry for ' + relative);
      imports.push(
        'import { ' +
          name +
          ' } from "' +
          base +
          '/' +
          relative.slice(0, -3) +
          '";',
      );
      names[kind].push(name);
    }
  }
  const points = [];
  function findLists(node) {
    if (
      (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) &&
      node.initializer &&
      ts.isArrayLiteralExpression(node.initializer)
    ) {
      const key = node.name.getText();
      if (key === 'PROVIDERS' || key === 'R26_CONTROLLERS')
        points.push({
          at: node.initializer.elements.pos,
          list: key === 'PROVIDERS' ? names.service : names.controller,
        });
    }
    ts.forEachChild(node, findLists);
  }
  findLists(module);
  if (points.length !== 2) throw new Error('Unexpected R26 module layout');
  let result = original;
  for (const { at, list } of points.sort((a, b) => b.at - a.at))
    result = result.slice(0, at) + list.join(',') + ',' + result.slice(at);
  staged.set(file, {
    original,
    transformed: imports.join('\n') + '\n' + result,
  });
}

if (args.includes('--write') && staged.size > 0) {
  try {
    for (const [file, { transformed }] of staged)
      fs.writeFileSync(file, transformed);
    execFileSync(
      path.join(
        root,
        'node_modules/.bin/oxfmt' +
          (process.platform === 'win32' ? '.cmd' : ''),
      ),
      ['--write', ...staged.keys()],
      { cwd: root, stdio: 'inherit' },
    );
  } catch (error) {
    for (const [file, { original }] of staged) fs.writeFileSync(file, original);
    throw error;
  }
}
function adapt(file, source) {
  const n = Number(file.match(/\/f(\d{2})-/)[1]),
    svc = file.endsWith('service.ts'),
    test = file.endsWith('spec.ts');
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const edits = [];
  const add = (a, b, s) => edits.push([a, b, s]);
  const ins = (a, s) => add(a, a, s);
  const replace = (node, s) => add(node.getStart(), node.end, s);
  // The first three services with a constructor guard need its injection token replaced.
  const existingGuard = [2, 4, 5].includes(n);
  function visit(node) {
    if (
      svc &&
      ts.isClassDeclaration(node) &&
      node.name?.text.endsWith('Service')
    ) {
      for (let m of node.members) {
        if (ts.isPropertyDeclaration(m) && m.name.getText() === 'resilience')
          replace(m, '');
        if (ts.isConstructorDeclaration(m)) {
          if (existingGuard) {
            const last = m.parameters.at(-1);
            replace(
              last,
              '@InjectGuard(R26TenantResilienceGuard) resilienceGuard: R26TenantResilienceGuard',
            );
            for (let s of m.body.statements)
              if (s.getText().includes('new R26TenantResilienceGuard'))
                replace(s, 'this.resilienceGuard = resilienceGuard;');
          } else {
            ins(
              m.parameters.pos,
              '@InjectGuard(R26TenantResilienceGuard) private readonly resilience: R26TenantResilienceGuard, ',
            );
            for (let s of m.body.statements)
              if (s.getText().includes('new R26TenantResilienceGuard'))
                replace(s, '');
          }
        }
        if (
          ts.isMethodDeclaration(m) &&
          /this\.resilience(?:Guard)?\./.test(m.getText()) &&
          !m.modifiers?.some((x) => x.kind === ts.SyntaxKind.AsyncKeyword)
        ) {
          ins(m.name.getStart(), 'async ');
          if (m.type) replace(m.type, 'Promise<' + m.type.getText() + '>');
        }
      }
    }
    if (ts.isCallExpression(node)) {
      const ex = node.expression.getText();
      if (svc && /^this\.resilience(Guard)?\./.test(ex))
        ins(node.getStart(), 'await ');
      if (svc && ex.endsWith('.createIdempotent')) {
        const val =
          n === 2
            ? 'params.input'
            : [43, 49, 64].includes(n)
              ? 'parsed.data'
              : n === 73 &&
                  node.getStart() <
                    source.indexOf('public async executeMcpCall')
                ? '{method,toolName:tool.name,arguments:rawArgs}'
                : 'input';
        ins(
          node.arguments[1].getStart() + 1,
          val.startsWith('{')
            ? 'requestPayload: ' + val + ', '
            : 'requestPayload: { ...' + val + ' }, ',
        );
      }
      if (
        test &&
        /\.(setTenantDegraded|setDegradedMode|recordFailure|recordSuccess|isTenantDegraded|assertRateLimit)$/.test(
          ex,
        ) &&
        !ts.isAwaitExpression(node.parent) &&
        !ts.isPropertyAccessExpression(node.parent) &&
        !ts.isCallExpression(node.parent)
      )
        ins(node.getStart(), 'await ');
    }
    if (test && ts.isNewExpression(node)) {
      const name = node.expression.getText();
      if (/^TypeOrmR26Batch\d+StateRepository$/.test(name))
        replace(node, 'new ' + name + '(...featureStoreArgs())');
      if (/^R26F\d+.*Service$/.test(name) && !existingGuard)
        ins(node.arguments.pos, 'featureGuard(), ');
      if (name === 'R26TenantResilienceGuard')
        replace(
          node,
          'featureGuard(' + (node.arguments?.[2]?.getText() ?? '') + ')',
        );
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  for (let [a, b, s] of edits.sort((u, v) => v[0] - u[0]))
    source = source.slice(0, a) + s + source.slice(b);
  if (svc)
    source = "import {Inject as InjectGuard} from '@nestjs/common';\n" + source;
  if (test) {
    const needed = ['featureStoreArgs', 'featureGuard'].filter((name) =>
      source.includes(name + '('),
    );
    source =
      'import {' +
      [...needed, 'registerFeatureFixture'].join(',') +
      "} from '" +
      base +
      "/testing/r26-feature-fixture';\nregisterFeatureFixture();\n" +
      source;
    if (n === 4)
      source = source.replace(
        '    resilienceGuard,',
        '    resilienceGuard ?? featureGuard(),',
      );
    if (n === 76)
      source = source.replaceAll('findBySha256Hash', 'findActiveByHash');
    if (n === 79)
      source = source
        .replaceAll("'degradedMode' in ", "!('record' in ")
        .replaceAll(/!\('record' in (\w+)\) \{/g, "!('record' in $1)) {");
  }

  // Charge the bucket and read the same locked breaker state without a second transaction.
  if (svc && [13, 68].includes(n)) {
    const check =
      n === 13
        ? 'await this.resilience.assertRateLimit(tenantId, 1);'
        : 'await this.resilience.assertRateLimit(tenantId);';
    const next =
      'const isDegraded = await this.resilience.isTenantDegraded(tenantId);';
    if (!source.includes(check) || !source.includes(next))
      throw new Error('Unexpected merge guard');
    source = source
      .replace(check, 'const isDegraded = ' + check)
      .replace(next, '');
  }
  // Retain actor and resource binding in the forecast audit chain.
  if (n === 5 && svc) {
    source = source
      .replace(
        'idempotencyKey: record.idempotencyKey,',
        'idempotencyKey: record.idempotencyKey, id:record.id, actorId:record.createdBy,',
      )
      .replace(
        'version: record.version,\n            },\n            checkpoints',
        'version: record.version, actorId:latestCheckpoint.metadataJson["actorId"],\n            },\n            checkpoints',
      );
  }
  if (test) {
    source = source.replace(
      "roles: userId.startsWith('viewer')\n              ? ['viewer']\n              : ['operator', 'member', 'viewer'],",
      "roles: userId.startsWith('viewer')\n              ? ['viewer'] as const\n              : ['operator', 'member', 'viewer'] as const,",
    );
    // Check the real transaction rows, including tenant-scoped fault injections.
    if (n === 5)
      source = source.replace(
        "checkpointRepo.rows[0].digestSha256 = 'f'.repeat(64);",
        "await featureRepository(5,'checkpoints').update({sequenceNo:1},{digestSha256:'f'.repeat(64)});",
      );
    if (n === 18)
      source = source
        .replace(
          'const persistedRow = f18Repo.rows.find((r) => r.id === created.record.id);',
          "const persistedRow = await featureRepository(18,'state').findOneBy({id:created.record.id});",
        )
        .replace(
          'let decryptErr: ForbiddenException',
          "await featureRepository(18,'state').update({id:created.record.id},{payloadJson:persistedRow?.payloadJson});\n    let decryptErr: ForbiddenException",
        );
    if (n === 69)
      source = source.replace(
        'f69Repo.rows[0].payloadJson',
        "(await featureRepository(69,'state').find())[0].payloadJson",
      );
    source = source.replace(/(\w+)\.rows\b/g, (a, name) =>
      /^(checkpointRepo|ckptMock|ckpt|cpRepo|ledger|ledgerRepo)$/.test(name)
        ? '(await featureRepository(' +
          n +
          ",'" +
          (name.startsWith('ledger') ? 'usage_ledger' : 'checkpoints') +
          "').find())"
        : a,
    );
    source = source.replace(
      /expect\((f\d+(?:Mock\.repo|Repo)|ledgerRepo|checkpointRepo)\.save\)(\.not)?\.(toHaveBeenCalledTimes\(1\)|toHaveBeenCalled\(\))/g,
      (a, name, neg, match) =>
        'expect(await featureRepository(' +
        n +
        ",'" +
        (name.startsWith('f')
          ? 'state'
          : name.startsWith('ledger')
            ? 'usage_ledger'
            : 'checkpoints') +
        "').count())" +
        (neg
          ? '.toBe(0)'
          : match.includes('Times')
            ? '.toBe(1)'
            : '.toBeGreaterThan(0)'),
    );
    source = source
      .replace(/const originalSave = f\d+Repo.save[^;]+;/g, '')
      .replace(
        /f\d+Repo\.save\.mockRejectedValue\(/g,
        'const writeFailure = jest.spyOn(featureRepository(' +
          n +
          ",'state'),'save').mockRejectedValue(",
      )
      .replace(
        /f\d+Repo\.save\.mockImplementation\((?:originalSave|async \(entity\) => \{[^}]*\})\);/g,
        'writeFailure.mockRestore();',
      );
    source = source.replace(
      'for (let i = 0; i < 120; i += 1) {',
      "await freezeRefill('ws-burst');\n    for (let i = 0; i < 120; i += 1) {",
    );
    if (source.includes('featureRepository('))
      source = source.replace(
        'import {feature',
        'import {featureRepository, feature',
      );
    if (source.includes('freezeRefill('))
      source = source.replace(
        'import {feature',
        'import {freezeRefill, feature',
      );
  }

  source = source.replace(
    /if [(]originalSave[)] [{]\s*writeFailure.mockRestore[(][)];\s*[}]/g,
    'writeFailure.mockRestore();',
  );
  return source;
}

// Drop obsolete mock declarations and imports using TypeScript's unused-local fix.
// A new pass may reveal a helper whose final reference was just deleted.
function cleanUnused(file, source) {
  // Remove assignments to test doubles that are now replaced by transaction-scoped repositories.
  if (file.endsWith('.spec.ts'))
    source = source.replace(
      /^\s*(?:f\d+(?:Mock|Repo)|ledger(?:Mock|Repo)|ckpt(?:Mock|Repo)|checkpointRepo)\s*=\s*createMockTypeOrmRepo<[^;]+>\(\);/gm,
      '',
    );
  const name = path.resolve(file);
  let revision = 0;
  const host = {
    getScriptFileNames: () => [name],
    getCompilationSettings: () => ({
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      noResolve: true,
      noLib: true,
      types: [],
      experimentalDecorators: true,
      emitDecoratorMetadata: true,
      noUnusedLocals: true,
    }),
    getScriptVersion: () => String(revision),
    getScriptSnapshot: (f) =>
      f === name ? ts.ScriptSnapshot.fromString(source) : undefined,
    getCurrentDirectory: () => process.cwd(),
    getDefaultLibFileName: () => '',
    readFile: () => undefined,
    fileExists: (f) => f === name,
  };
  const service = ts.createLanguageService(host);
  try {
    for (; revision < 8; revision++) {
      if (
        !service
          .getSemanticDiagnostics(name)
          .some((d) => [6133, 6192, 6196, 6198].includes(d.code))
      )
        break;
      const { changes } = service.getCombinedCodeFix(
        { type: 'file', fileName: name },
        'unusedIdentifier_delete',
        ts.getDefaultFormatCodeSettings(),
        {},
      );
      if (!changes.length) break;
      const next = ts.textChanges.applyChanges(source, changes[0].textChanges);
      if (next === source) break;
      source = next;
    }
    const importChanges = service.organizeImports(
      {
        type: 'file',
        fileName: name,
        mode: ts.OrganizeImportsMode.RemoveUnused,
      },
      ts.getDefaultFormatCodeSettings(),
      {},
    );
    if (importChanges.length)
      source = ts.textChanges.applyChanges(
        source,
        importChanges[0].textChanges,
      );
    return source;
  } finally {
    service.dispose();
  }
}
