import { randomBytes } from 'node:crypto';
import { convertCents } from '../fx-cents';
import { computeFxSplitAttribution } from '../f47-fx-split-credit.service';
import { CreateFxSplitCreditSchema } from '../f47-fx-split-credit.schema';
const input = {
  dealId: 'deal',
  baseCurrency: 'USD',
  sourceCurrency: 'EUR',
  amountSource: 1.005,
  lockedFxRate: 1,
  fxRateDate: '2026-02-28',
  fxRateSource: 'ECB' as const,
  signingSecret: randomBytes(32).toString('hex'),
  splits: ['b', 'a'].map((repId) => ({
    repId,
    role: 'AE' as const,
    creditPct: 50,
  })),
};
it('breaks ties by representative ID, independently of request order', () => {
  for (const splits of [input.splits, [...input.splits].reverse()]) {
    const result = computeFxSplitAttribution({ ...input, splits });
    expect(result.normalizedBaseCents).toBe(101);
    expect(
      result.allocations.find((a) => a.repId === 'a')?.allocatedBaseCents,
    ).toBe(51);
    expect(result.roundingDiscrepancyCents).toBe(0);
  }
});
it('rejects missing rates, impossible dates and unsupported precision', () => {
  expect(
    CreateFxSplitCreditSchema.safeParse({ ...input, lockedFxRate: undefined })
      .success,
  ).toBe(false);
  expect(
    CreateFxSplitCreditSchema.safeParse({ ...input, fxRateDate: '2026-02-29' })
      .success,
  ).toBe(false);
  expect(() => convertCents(1, 1e-9)).toThrow();
  expect(() => convertCents(1e17, 1)).toThrow();
});
