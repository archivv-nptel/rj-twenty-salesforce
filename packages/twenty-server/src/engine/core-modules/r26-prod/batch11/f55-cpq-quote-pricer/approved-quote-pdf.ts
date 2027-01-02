import { createElement } from 'react';
import {
  Document,
  Font,
  Page,
  Text,
  View,
  renderToBuffer,
} from '@react-pdf/renderer';
import { LIBERATION_SANS_REGULAR_BASE64 } from 'src/engine/core-modules/dpa/pdf/fonts/liberation-sans.fonts';
import { type CpqQuoteManifest } from './f55-cpq-quote-pricer.service';
import { type QuoteLineItem } from './f55-cpq-quote-pricer.schema';

const family = 'R26QuoteSans';
Font.register({
  family,
  src: 'data:font/ttf;base64,' + LIBERATION_SANS_REGULAR_BASE64,
});
export function renderApprovedQuote(
  id: string,
  version: number,
  manifest: CpqQuoteManifest,
  items: QuoteLineItem[],
) {
  const amount = (cents: number) =>
    manifest.currency +
    ' ' +
    Math.floor(cents / 100) +
    '.' +
    String(cents % 100).padStart(2, '0');
  const line = (text: string, size = 10) =>
    createElement(Text, { style: { fontSize: size, marginBottom: 6 } }, text);
  const doc = createElement(
    Document,
    { title: 'Quote ' + id },
    createElement(
      Page,
      {
        size: 'A4',
        style: { padding: 44, fontFamily: family, color: '#182a40' },
      },
      line('Approved quote', 22),
      line(id + '   /   Revision ' + version),
      line(
        'Opportunity ' +
          manifest.opportunityId +
          '   /   Pricebook ' +
          manifest.pricebookVersion,
      ),
      ...manifest.pricedLines.map((price, index) => {
        const item = items[index];
        return createElement(
          View,
          {
            key: price.sku,
            wrap: false,
            style: {
              borderBottomWidth: 1,
              borderBottomColor: '#dae1e9',
              paddingVertical: 9,
            },
          },
          line(item.productName + '   /   ' + price.sku, 12),
          line(
            item.quantity +
              ' units    ' +
              item.termMonths +
              ' months    ' +
              item.discountPct +
              '% discount',
          ),
          line(
            'Monthly ' +
              amount(price.netMonthlyCents) +
              '    Contract ' +
              amount(price.lineTcvCents),
          ),
        );
      }),
      createElement(
        View,
        { wrap: false, style: { paddingTop: 18 } },
        line('Subtotal ' + amount(manifest.subtotalTcvCents)),
        line('Discount ' + amount(manifest.totalDiscountCents)),
        line('Total contract value ' + amount(manifest.netTcvCents), 16),
        line('Annual contract value ' + amount(manifest.netAcvCents)),
        line('SHA-256  ' + manifest.quoteDigestSha256, 8),
      ),
    ),
  );
  return renderToBuffer(doc);
}
