/** @jest-environment node */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import R26ProdHubPageDefault, {
  R26_PROD_BATCHES,
  R26ProdHubPage,
} from '@/r26-prod/components/R26ProdHubPage';

describe('R26ProdHubPage (Unified /r26-prod Navigation Hub)', () => {
  it('exports R26ProdHubPage as both named and default export', () => {
    expect(R26ProdHubPageDefault).toBe(R26ProdHubPage);
  });

  it('defines all 16 batches and exactly 80 unique features (R26-F01..R26-F80)', () => {
    expect(R26_PROD_BATCHES).toHaveLength(16);

    const seenCodes = new Set<string>();
    R26_PROD_BATCHES.forEach((batch, index) => {
      const expectedBatchNumber = index + 1;
      expect(batch.batchNumber).toBe(expectedBatchNumber);
      expect(batch.routePath).toBe(`/r26-prod/batch${expectedBatchNumber}`);
      expect(batch.title.length).toBeGreaterThan(0);
      expect(batch.range.length).toBeGreaterThan(0);
      expect(batch.features).toHaveLength(5);

      for (const feature of batch.features) {
        expect(feature.name.length).toBeGreaterThan(0);
        seenCodes.add(feature.code);
      }
    });

    expect(seenCodes.size).toBe(80);

    for (let i = 1; i <= 80; i += 1) {
      const code = `R26-F${String(i).padStart(2, '0')}`;
      expect(seenCodes.has(code)).toBe(true);
    }
  });

  it('SSR-renders summary metrics, search input, and all 16 batch links', () => {
    const html = renderToStaticMarkup(<R26ProdHubPage />);

    expect(html).toContain('data-testid="r26-hub-search"');
    expect(html).toContain('16 Batches');
    expect(html).toContain('80 Production Features');
    expect(html).toContain('R26-F01–R26-F80');
    expect(html).toContain('Showing 16 of 16 batches');

    for (let batchNumber = 1; batchNumber <= 16; batchNumber += 1) {
      expect(html).toContain(`href="/r26-prod/batch${batchNumber}"`);
      expect(html).toContain(`Open Batch ${batchNumber} Console`);
    }
  });

  it('filters batches by feature code via initialQuery', () => {
    const html = renderToStaticMarkup(
      <R26ProdHubPage initialQuery="R26-F55" />,
    );

    expect(html).toContain('Showing 1 of 16 batches');
    expect(html).toContain('href="/r26-prod/batch11"');
    expect(html).toContain('Open Batch 11 Console');
    expect(html).toContain('Native CPQ Quote Builder');
    expect(html).not.toContain('href="/r26-prod/batch1"');
  });

  it('filters batches case-insensitively by title or feature name', () => {
    const html = renderToStaticMarkup(
      <R26ProdHubPage initialQuery="geo-replication" />,
    );

    expect(html).toContain('Showing 1 of 16 batches');
    expect(html).toContain('href="/r26-prod/batch8"');
    expect(html).toContain('Open Batch 8 Console');
    expect(html).not.toContain('href="/r26-prod/batch11"');
  });

  it('renders an empty state when initialQuery matches no batches or features', () => {
    const html = renderToStaticMarkup(
      <R26ProdHubPage initialQuery="R26-F99-NONEXISTENT" />,
    );

    expect(html).toContain('Showing 0 of 16 batches');
    expect(html).toContain('data-testid="r26-hub-empty"');
    expect(html).not.toContain('Open Batch 1 Console');
  });
});
