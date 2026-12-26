import { visibleHierarchy } from '../visible-hierarchy';
import { CreateF64AccountHierarchySchema } from '../f64-account-hierarchy-whitespace.schema';
it('never retains masked source revenue and rejects unmasking it through a move', () => {
  const source = CreateF64AccountHierarchySchema.parse({
    hierarchyName: 'Region',
    catalogProductLines: ['Tools'],
    accounts: [
      {
        accountId: 'aa',
        accountName: 'Local',
        annualRecurringRevenueUsd: 99,
        arrVisibilityMasked: true,
      },
    ],
  });
  const masked = visibleHierarchy(source);
  expect(masked.accounts[0].annualRecurringRevenueUsd).toBe(0);
  expect(source.accounts[0].annualRecurringRevenueUsd).toBe(99);
  expect(() =>
    visibleHierarchy(
      {
        ...source,
        accounts: [{ ...source.accounts[0], arrVisibilityMasked: false }],
      },
      masked,
    ),
  ).toThrow();
});
