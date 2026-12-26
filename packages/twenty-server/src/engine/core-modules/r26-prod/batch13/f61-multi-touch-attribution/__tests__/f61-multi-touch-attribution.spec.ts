import { randomBytes } from 'node:crypto';
import { CreateMultiTouchAttributionSchema } from '../f61-multi-touch-attribution.schema';
import { computeMultiTouchAttribution } from '../f61-multi-touch-attribution.service';
const raw = {
  accountId: 'aa',
  dealId: 'dd',
  revenueCents: 2,
  model: 'LINEAR',
  touchpoints: ['dd', 'bb', 'aa', 'cc'].map((touchId) => ({
    touchId,
    source: 'R05_WEB',
    channel: 'web',
    occurredAtIso: '2026-10-01T11:00:00Z',
  })),
};
const secret = randomBytes(32).toString('hex');
it('requires consent evidence and handles a missing first milestone deterministically', () => {
  expect(CreateMultiTouchAttributionSchema.safeParse(raw).success).toBe(false);
  const input = CreateMultiTouchAttributionSchema.parse({
    ...raw,
    consentReceiptId: 'consent-12',
  });
  const result = computeMultiTouchAttribution('ws', input, secret);
  expect(result.allocations.map((a) => a.attributedRevenueCents)).toEqual([
    1, 1, 0, 0,
  ]);
  expect(result.allocations[0].touchId).toBe('aa');
  expect(
    computeMultiTouchAttribution(
      'ws',
      { ...input, touchpoints: [...input.touchpoints].reverse() },
      secret,
    ),
  ).toEqual(result);
});
