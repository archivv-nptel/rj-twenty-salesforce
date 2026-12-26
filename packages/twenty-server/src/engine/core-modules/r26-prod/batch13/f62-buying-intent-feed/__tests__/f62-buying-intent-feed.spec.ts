import { randomBytes } from 'node:crypto';
import { CreateBuyingIntentFeedSchema } from '../f62-buying-intent-feed.schema';
import { evaluateBuyingIntentFeed } from '../f62-buying-intent-feed.service';
const signal = {
  signalId: 's1',
  signalType: 'funding_round',
  strength: 90,
  icpScore: 88,
  source: 'crm',
  occurredAt: '2026-11-03T00:00:00Z',
};
const raw = {
  accountId: 'aa',
  companyDomain: 'demo.example',
  feedWindowHours: 2,
  signals: [signal],
};
const input = CreateBuyingIntentFeedSchema.parse({
  ...raw,
  consentReceiptId: 'receipt-62',
});
const secret = randomBytes(32).toString('hex');
it('expires at the exact cutoff, rejects the future and reports no lift without observations', () => {
  expect(CreateBuyingIntentFeedSchema.safeParse(raw).success).toBe(false);
  const start = Date.parse(signal.occurredAt);
  const before = evaluateBuyingIntentFeed(
    'tenant',
    input,
    secret,
    start + 7199999,
  );
  expect(before.qualifiedSignalCount).toBe(1);
  expect(before.replyRateLiftMultiplier).toBeNull();
  expect(
    evaluateBuyingIntentFeed('tenant', input, secret, start + 7200000)
      .expiredSignalIds,
  ).toEqual(['s1']);
  expect(() =>
    evaluateBuyingIntentFeed('tenant', input, secret, start - 1),
  ).toThrow();
});
