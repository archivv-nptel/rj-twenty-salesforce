import { priceLineItemDeterministic as price } from '../f55-cpq-quote-pricer.service';
const item = {
  sku: 'AA',
  productName: 'Seat',
  pricingModel: 'GRADUATED' as const,
  quantity: 3,
  termMonths: 12,
  discountPct: 0,
  tiers: [
    { upToUnits: 2, unitPriceCents: 10 },
    { upToUnits: null, unitPriceCents: 5 },
  ],
};
it('distinguishes graduated and volume bounds and rounds half cents up', () => {
  expect(price(item).grossMonthlyCents).toBe(25);
  expect(price({ ...item, pricingModel: 'VOLUME' }).grossMonthlyCents).toBe(15);
  expect(price({ ...item, discountPct: 50 }).netMonthlyCents).toBe(13);
});
it('rejects unpriced units, interior open tiers, mixed flat rates and unsafe totals', () => {
  expect(() => price({ ...item, tiers: [item.tiers[0]] })).toThrow();
  expect(() => price({ ...item, tiers: [...item.tiers].reverse() })).toThrow();
  expect(() => price({ ...item, pricingModel: 'FLAT' })).toThrow();
  expect(() =>
    price({
      ...item,
      tiers: [{ upToUnits: null, unitPriceCents: Number.MAX_SAFE_INTEGER }],
    }),
  ).toThrow();
});
