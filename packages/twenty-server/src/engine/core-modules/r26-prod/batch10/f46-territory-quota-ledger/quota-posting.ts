import { BadRequestException, ConflictException } from '@nestjs/common';

import {
  type QuotaPosting,
  type TerritoryRule,
} from './f46-territory-quota-ledger.schema';

export type LedgerEntry = {
  entryId: string;
  sourceId: string;
  ownerRepId: string;
  territoryCode: string;
  ruleId: string;
  cents: number;
  actorId: string;
  version: number;
  reverses?: string;
  allocationId?: string;
  allocationVersion?: number;
  fxRateDate?: string;
  lockedFxRate?: number;
};

export function postCredit(
  history: readonly LedgerEntry[],
  posting: QuotaPosting,
  rule: TerritoryRule | undefined,
  actorId: string,
  version: number,
): LedgerEntry[] {
  if (history.some((entry) => entry.entryId === posting.entryId)) {
    throw new ConflictException('Duplicate quota posting');
  }
  if (history.length >= 1000) {
    throw new ConflictException('Quarterly ledger is full');
  }
  if (posting.kind === 'REVERSE') {
    const original = history.find(
      (entry) => entry.entryId === posting.reverses,
    );
    if (
      !original ||
      original.reverses ||
      history.some((entry) => entry.reverses === posting.reverses)
    ) {
      throw new ConflictException('Credit unavailable for reversal');
    }
    return [
      ...history,
      {
        ...original,
        entryId: posting.entryId,
        actorId,
        version,
        reverses: original.entryId,
        cents: -original.cents,
      },
    ];
  }
  if (!rule) {
    throw new BadRequestException('No territory matches this lead');
  }
  if (
    history.some(
      (entry) =>
        entry.sourceId === posting.sourceId &&
        !entry.reverses &&
        !history.some((reversal) => reversal.reverses === entry.entryId),
    )
  ) {
    throw new ConflictException(
      'Reverse the previous credit before reassignment',
    );
  }
  return [
    ...history,
    {
      entryId: posting.entryId,
      actorId,
      version,
      ruleId: rule.ruleId,
      sourceId: posting.sourceId,
      ownerRepId: rule.ownerRepId,
      territoryCode: rule.territoryCode,
      cents: posting.cents,
    },
  ];
}
