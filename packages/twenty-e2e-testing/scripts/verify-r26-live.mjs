import { strict as assert } from 'node:assert';
import { chromium } from 'playwright';
import { bundle } from './build-r26-console.mjs';

const [baseUrl, ...codes] = process.argv.slice(2);
assert.equal(new URL(baseUrl).hostname, '127.0.0.1');
assert.ok(codes.length);
const browser = await chromium.launch({
  executablePath: process.env.R26_CHROMIUM_PATH,
});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page
    .context()
    .addCookies([{ name: 'fixture', value: 'member', url: baseUrl }]);
  await page.route(baseUrl + '/r26-prod/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><body><div id="root"></div><script src="/bundle.js"></script></body></html>',
    }),
  );
  await page.route(baseUrl + '/bundle.js', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: Buffer.from(bundle),
    }),
  );
  const button = (name) => page.getByRole('button', { name, exact: true });
  for (const code of codes) {
    const batch = 'batch' + Math.ceil(Number(code.slice(-2)) / 5);
    const empty = page.getByTestId('r26-' + batch + '-empty-state');
    const rowPrefix = 'r26-' + batch + '-record-';
    await page.goto(baseUrl + '/r26-prod/' + batch + '?feature=' + code);
    await page
      .getByRole('tab', { selected: true, name: new RegExp(code) })
      .waitFor();
    await empty.waitFor();
    if (code === 'R26-F42') {
      await button('Add formula').click();
      await page.getByTestId('formula-remove-2').click();
      await page
        .getByTestId('formula-expression-0')
        .fill('amount * quantity + 5');
    }
    if (code === 'R26-F47') {
      await page.getByTestId('fx-ecb').click();
      await page.waitForFunction(
        () =>
          document.getElementById('r26-create-R26-F47-lockedFxRate')?.value ===
          '1.29',
        null,
        { timeout: 5000 },
      );
      assert.equal(
        await page.locator('#r26-create-R26-F47-fxRateSource').inputValue(),
        'ECB',
      );
    }
    if (code === 'R26-F62') {
      assert.ok(process.env.R26_FIXTURE_INTENT_RECEIPT);
      await page.getByTestId('intent-stream-id').waitFor();
    }
    if (code === 'R26-F61' || code === 'R26-F62') {
      await page.getByTestId('r26-toggle-json-mode').click();
      const editor = page.getByTestId('r26-json-editor');
      const input = JSON.parse(await editor.inputValue());
      assert.equal(input.consentReceiptId, '');
      if (code === 'R26-F61') {
        await page.getByTestId('r26-toggle-json-mode').click();
        await page.getByTestId('attribution-import').setInputFiles({
          name: 'events.json',
          mimeType: 'application/json',
          buffer: Buffer.from(
            JSON.stringify({
              ...input,
              consentReceiptId: process.env.R26_BROWSER_RECEIPT,
            }),
          ),
        });
        await page.waitForFunction(
          () =>
            document
              .getElementById('r26-create-R26-F61-consentReceiptId')
              ?.value.startsWith('v1.'),
          null,
          { timeout: 5000 },
        );
      } else {
        await editor.fill(
          JSON.stringify({
            ...input,
            consentReceiptId: process.env.R26_FIXTURE_INTENT_RECEIPT,
          }),
        );
        await page.getByTestId('r26-toggle-json-mode').click();
      }
    }
    if (code === 'R26-F68') {
      await button('Add candidate').click();
      const names = page.getByRole('textbox', { name: 'Name', exact: true });
      assert.equal(await names.count(), 4);
      await button('Remove candidate').last().click();
      assert.equal(await names.count(), 3);
      await names.first().fill('Acme Corporation Limited');
    }
    if (code === 'R26-F55') {
      await page.getByTestId('load-pricebook').click();
      await page.getByTestId('remove-product-1').click();
      await page.getByTestId('add-product').selectOption('R26-AI-PACK');
      await page.getByTestId('quote-quantity-0').fill('51');
    }
    await button('Create Record').click();
    await page
      .getByText(/Created record /)
      .first()
      .waitFor();
    const row = page.locator('[data-testid^="' + rowPrefix + '"]');
    await row.first().waitFor();
    assert.equal(await row.count(), 1);
    const id = (await row.first().getAttribute('data-testid')).slice(
      rowPrefix.length,
    );
    await page.getByTestId('r26-sse-stream-btn-' + id).click();
    await page
      .getByText(/checkpoint/i)
      .first()
      .waitFor();
    if (code === 'R26-F68') {
      await row.getByText('Golden records', { exact: true }).waitFor();
      await row
        .locator('summary')
        .filter({ hasText: 'rec-acme-1' })
        .first()
        .click();
      await row.getByRole('columnheader', { name: 'Source record' }).waitFor();
      await row.getByRole('cell', { name: 'Enterprise Software' }).waitFor();
    }
    await button('Edit').click();
    if (code === 'R26-F42') {
      const expression = row.getByTestId('formula-expression-0');
      assert.equal(await expression.inputValue(), 'amount * quantity + 5');
      await expression.fill('amount * quantity + 7');
    }
    if (code === 'R26-F55') {
      const quantity = row.getByTestId('quote-quantity-0');
      assert.equal(await quantity.inputValue(), '51');
      await quantity.fill('52');
    }
    await button('Save Update').click();
    await page
      .getByText(/Updated record .*version 2/)
      .first()
      .waitFor();
    await page.reload();
    await page.getByTestId('r26-version-badge-' + id).waitFor();
    if (code === 'R26-F47') {
      await row
        .getByRole('button', { name: 'Lock closing allocation' })
        .click();
      await page
        .getByText(/Updated record .*version 3/)
        .first()
        .waitFor();
      await page.reload();
      await row.getByRole('button', { name: 'Reopen allocation' }).click();
      await page
        .getByText(/Updated record .*version 4/)
        .first()
        .waitFor();
      assert.match(await row.innerText(), /"closeRevisions"/);
    }
    if (code === 'R26-F68') {
      await button('Undo merge').click();
      await page
        .getByText(/Updated record .*version 3/)
        .first()
        .waitFor();
      await page.reload();
      await page.getByTestId('r26-version-badge-' + id).waitFor();
      assert.equal(await button('Undo merge').count(), 0);
      await row
        .getByText('Original records and relationships restored.')
        .waitFor();
      await row.getByText('Merge data', { exact: true }).click();
      assert.match(await row.innerText(), /"unmerged": true/);
      assert.match(await row.innerText(), /Acme Corporation Limited/);
    }
    if (code === 'R26-F42') {
      assert.match(await row.innerText(), /"subtotal": 207/);
    }
    if (code === 'R26-F46') {
      await row.getByTestId('quota-actions').click();
      await row.getByTestId('quota-source').fill('lead-account-46');
      await row.getByRole('button', { name: 'Apply action' }).click();
      await page
        .getByText(/Updated record .*version 3/)
        .first()
        .waitFor();
      await page.reload();
      await row.waitFor();
      assert.match(await row.innerText(), /lead-account-46/);
      assert.match(await row.innerText(), /ae-alice/);
    }
    if (code === 'R26-F55') {
      await button('Edit').click();
      assert.equal(
        await row.getByTestId('quote-quantity-0').inputValue(),
        '52',
      );
      await button('Cancel').click();
      await row.getByTestId('cpq-approve').click();
      await page
        .getByText(/Updated record .*version 3/)
        .first()
        .waitFor({ timeout: 5000 });
      await page.reload();
      await page.getByTestId('r26-version-badge-' + id).waitFor();
      assert.match(await row.innerText(), /"reviewedVersion": 2/);
      const [pdf] = await Promise.all([
        page.waitForResponse((r) => r.url().endsWith('/' + id + '/pdf'), {
          timeout: 10000,
        }),
        row.getByRole('button', { name: 'Download approved quote' }).click(),
      ]);
      assert.equal(pdf.status(), 200);
      assert.equal(pdf.headers()['content-type'], 'application/pdf');
      assert.equal((await pdf.body()).subarray(0, 5).toString(), '%PDF-');
      assert.equal(await row.getByTestId('cpq-approve').count(), 0);
    }
    await button('Delete').click();
    await page
      .getByText(/Deleted record /)
      .first()
      .waitFor();
    await page.reload();
    await empty.waitFor();
    assert.deepEqual(errors, []);
    console.log(
      'PASS live Playwright',
      code,
      'deep link, create, stream, edit, reload, delete and empty state',
    );
  }
} finally {
  await browser.close();
}
