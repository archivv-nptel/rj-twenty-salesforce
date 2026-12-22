import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const front = new URL('../../twenty-front/', import.meta.url);
const frontRequire = createRequire(new URL('package.json', front));
const { build } = frontRequire('esbuild');
const { transform } = frontRequire('@swc/core');
const components = fileURLToPath(
  new URL('src/modules/r26-prod/components/', front),
);
const pages = Array.from(
  { length: 16 },
  (_, index) => `R26Batch${index + 1}ConsolePage`,
);
const { outputFiles } = await build({
  stdin: {
    contents: `
    import '../testing/activateEnglish';
    import {createRoot} from 'react-dom/client';
    import {R26ProdHubPage} from './R26ProdHubPage';
    ${pages.map((page) => `import {${page}} from './${page}';`).join('\n')}
    const pages=[${pages.join(',')}];
    const index=Number(location.pathname.split('batch')[1])-1;
    const Page=pages[index]??R26ProdHubPage;
    createRoot(document.getElementById('root')).render(<Page/>);`,
    resolveDir: components,
    loader: 'tsx',
  },
  define: { 'process.env.NODE_ENV': '"production"' },
  jsx: 'automatic',
  plugins: [
    {
      name: 'r26-lingui',
      setup(builder) {
        builder.onLoad(
          { filter: /[/\\]r26-prod[/\\].*\.tsx?$/ },
          async ({ path }) => {
            const result = await transform(await readFile(path, 'utf8'), {
              filename: path,
              swcrc: false,
              configFile: false,
              jsc: {
                target: 'es2022',
                parser: { syntax: 'typescript', tsx: path.endsWith('.tsx') },
                transform: { react: { runtime: 'automatic' } },
                experimental: {
                  plugins: [[frontRequire.resolve('@lingui/swc-plugin'), {}]],
                },
              },
            });
            return { contents: result.code, loader: 'js' };
          },
        );
      },
    },
  ],
  bundle: true,
  minify: true,
  write: false,
});
const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/bundle.js') {
    response.writeHead(200, { 'Content-Type': 'application/javascript' });
    response.end(outputFiles[0].contents);
  } else if (/^\/r26-prod(?:\/batch(?:[1-9]|1[0-6]))?$/.test(url.pathname)) {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(
      '<!doctype html><html lang="en"><title>Revenue console</title><div id="root"></div><script src="/bundle.js"></script></html>',
    );
  } else {
    response.writeHead(404);
    response.end();
  }
});
await new Promise((resolve, reject) =>
  server.once('error', reject).listen(0, '127.0.0.1', resolve),
);
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.R26_CHROMIUM_PATH,
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(7000);
  const base = `http://127.0.0.1:${server.address().port}`;
  await page.goto(base + '/r26-prod');
  assert.equal(
    await page.locator('[data-testid^="r26-hub-batch-card-"]').count(),
    16,
  );
  assert.equal(
    await page.locator('[data-testid^="r26-hub-feature-"]').count(),
    80,
  );
  await page.getByTestId('r26-hub-search').fill('unknown-query-000');
  await page.getByTestId('r26-hub-empty').waitFor();
  await page.getByTestId('r26-hub-search').fill('R26-F04');
  await page.getByTestId('r26-hub-feature-R26-F04').getByRole('link').click();
  await page.getByRole('tab', { selected: true, name: /R26-F04/ }).waitFor();
  assert.equal(
    (await page.getByRole('heading', { level: 1 }).innerText()).trim(),
    'R26 Batch 1 Production CRUD Console',
  );
  const editorToggle = page.getByTestId('r26-toggle-json-mode');
  await editorToggle.click();
  const editor = page.getByTestId('r26-json-editor');
  const draft = JSON.parse(await editor.inputValue());
  draft.recipients = ['sales@example.com'];
  await editor.fill(JSON.stringify(draft));
  await editorToggle.click();
  await editorToggle.click();
  assert.deepEqual(
    JSON.parse(await editor.inputValue()).recipients,
    draft.recipients,
  );
  // Unmerged feature routes are absent. A failed request must not look like an empty database.
  await page.getByTestId('r26-batch1-error-banner').waitFor();
  for (let batch = 1; batch <= 16; batch++) {
    await page.goto(base + '/r26-prod/batch' + batch);
    await page.getByTestId(`r26-batch${batch}-error-banner`).waitFor();
    const tabs = page.getByRole('tab');
    assert.equal(await tabs.count(), 5);
    await tabs.nth(4).click();
    await page
      .getByRole('tab', {
        selected: true,
        name: new RegExp('R26-F' + String(batch * 5).padStart(2, '0')),
      })
      .waitFor();
    await page.getByTestId('r26-toggle-json-mode').click();
    await page.getByTestId('r26-json-editor').waitFor();
    await page.getByTestId('r26-sse-stream-btn').click();
    await page
      .getByText('Select a saved record to stream checkpoints.')
      .waitFor();
  }
  assert.deepEqual(errors, []);
  console.log(
    'PASS production React bundle, hub search, deep link, 16 consoles, 80 entries, missing-route errors and record selection',
  );
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
