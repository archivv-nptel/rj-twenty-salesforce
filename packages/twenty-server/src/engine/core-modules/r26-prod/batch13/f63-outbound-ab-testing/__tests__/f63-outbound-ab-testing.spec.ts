import {
  computeTwoProportionZTest,
  normalizeAccountDomain,
  evaluateOutboundAbTest,
} from '../f63-outbound-ab-testing.service';
import { randomBytes } from 'node:crypto';
it('does not declare a winner before the planned analysis or with zero denominators', () => {
  for (const sent of [0, 100]) {
    const comparison = computeTwoProportionZTest({
      controlVariantId: 'aa',
      challengerVariantId: 'bb',
      controlSent: sent,
      controlConversions: sent / 10,
      challengerSent: sent,
      challengerConversions: sent / 2,
      significanceLevel: 0.05,
    });
    expect(comparison.sampleComplete).toBe(false);
    expect(comparison.winnerVariantId).toBeNull();
  }
});
it('canonicalizes account hosts and blocks ambiguous URLs and cross-account seats', () => {
  expect(normalizeAccountDomain('https://WWW.Acme.example./x')).toBe(
    'acme.example',
  );
  expect(() => normalizeAccountDomain('https://alice@other.example')).toThrow();
  expect(() =>
    evaluateOutboundAbTest({
      tenantId: 't',
      metric: 'reply_rate',
      signingSecret: randomBytes(32).toString('hex'),
      experimentName: 'sales',
      significanceLevel: 0.05,
      targetAccountDomain: 'company.example',
      targetSeatEmails: ['lead@other.example'],
      variants: ['a', 'b'].map((variantId, index) => ({
        variantId,
        label: variantId,
        channel: 'email' as const,
        weight: 50,
        isControl: !index,
        sent: 0,
        conversions: 0,
      })),
    }),
  ).toThrow();
});
