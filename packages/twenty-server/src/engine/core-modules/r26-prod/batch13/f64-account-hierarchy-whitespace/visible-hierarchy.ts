import { ForbiddenException } from '@nestjs/common';
import { type CreateF64AccountHierarchyInput } from './f64-account-hierarchy-whitespace.schema';
export function visibleHierarchy(
  input: CreateF64AccountHierarchyInput,
  prior?: CreateF64AccountHierarchyInput,
) {
  const hidden = new Set(
    (prior?.accounts ?? [])
      .filter((account) => account.arrVisibilityMasked)
      .map((account) => account.accountId),
  );
  return {
    ...input,
    accounts: input.accounts.map((node) => {
      if (hidden.has(node.accountId) && !node.arrVisibilityMasked) {
        throw new ForbiddenException(
          'Masked subsidiary requires a fresh authorized import',
        );
      }
      return node.arrVisibilityMasked
        ? { ...node, annualRecurringRevenueUsd: 0 }
        : node;
    }),
  };
}
