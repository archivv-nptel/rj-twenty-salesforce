import { ConflictException, ForbiddenException } from '@nestjs/common';
import { type EntityManager } from 'typeorm';
import { z } from 'zod';

async function workspace(manager: EntityManager, tenant: string) {
  const [row] = await manager.query<{ databaseSchema: string }[]>(
    'SELECT "databaseSchema" FROM core.workspace WHERE id=$1',
    [tenant],
  );
  if (!row || !/^workspace_[a-z0-9_]{1,50}$/.test(row.databaseSchema)) {
    throw new ForbiddenException('Missing workspace binding');
  }
  return '"' + row.databaseSchema + '"';
}
export async function companies(
  manager: EntityManager,
  tenant: string,
  ids: string[],
) {
  const schema = await workspace(manager, tenant);
  const rows = await manager.query<
    {
      accountId: string;
      accountName: string;
      annualRecurringRevenueUsd: number | null;
    }[]
  >(
    'SELECT id AS "accountId",name AS "accountName",("annualRecurringRevenueAmountMicros"::numeric/1000000)::float8 AS "annualRecurringRevenueUsd" FROM ' +
      schema +
      '."company" WHERE id=ANY($1::uuid[]) AND "deletedAt" IS NULL AND ("annualRecurringRevenueCurrencyCode" IS NULL OR "annualRecurringRevenueCurrencyCode"=\'USD\')',
    [ids],
  );
  if (rows.length !== ids.length) {
    throw new ConflictException('Missing or non-USD company');
  }
  return rows;
}
const groups = z.array(
  z.object({ primaryRecordId: z.uuid(), mergedRecordIds: z.array(z.uuid()) }),
);
const links = {
  person: 'companyId',
  opportunity: 'companyId',
  contact: 'pointOfContactId',
} as const;
const move = z.object({
  kind: z.enum(['person', 'opportunity', 'contact']),
  id: z.uuid(),
  from: z.uuid(),
  to: z.uuid(),
});
export async function reparent(
  manager: EntityManager,
  tenant: string,
  data: Record<string, unknown>,
) {
  const schema = await workspace(manager, tenant);
  const clusters = groups.parse(
    z.object({ clusters: groups }).parse(data.dedupe).clusters,
  );
  const changes: z.infer<typeof move>[] = [];
  const company = data.entityType === 'COMPANY';
  const ids = [
    ...new Set(
      clusters.flatMap((c) => [c.primaryRecordId, ...c.mergedRecordIds]),
    ),
  ];
  const rows = await manager.query<{ id: string }[]>(
    'SELECT id FROM ' +
      schema +
      (company ? '."company"' : '."person"') +
      ' WHERE id=ANY($1::uuid[]) AND "deletedAt" IS NULL ORDER BY id FOR UPDATE',
    [ids],
  );
  if (rows.length !== ids.length) {
    throw new ConflictException('Unbound CRM records');
  }
  for (const kind of Object.keys(links) as (keyof typeof links)[]) {
    if ((kind === 'contact') === company) {
      continue;
    }
    const table = schema + (kind === 'person' ? '."person"' : '."opportunity"');
    const field = '"' + links[kind] + '"';
    for (const group of clusters) {
      const to = group.primaryRecordId;
      const sources = group.mergedRecordIds.filter((id) => id !== to);
      if (!sources.length) {
        continue;
      }
      const moved = await manager.query<{ id: string; source: string }[]>(
        'WITH old AS (SELECT id,' +
          field +
          ' AS source FROM ' +
          table +
          ' WHERE ' +
          field +
          '=ANY($1::uuid[]) FOR UPDATE), changed AS (UPDATE ' +
          table +
          ' t SET ' +
          field +
          '=$2,"updatedAt"=now() FROM old WHERE t.id=old.id RETURNING t.id,old.source) SELECT * FROM changed',
        [sources, to],
      );
      for (const item of moved) {
        changes.push({ kind, id: item.id, from: item.source, to });
      }
    }
  }
  return changes;
}
export async function restore(
  manager: EntityManager,
  tenant: string,
  manifest: unknown,
) {
  const schema = await workspace(manager, tenant);
  for (const { kind, id, from, to } of z.array(move).parse(manifest)) {
    const table = schema + (kind === 'person' ? '."person"' : '."opportunity"');
    const field = '"' + links[kind] + '"';
    const rows = await manager.query<{ id: string }[]>(
      'WITH changed AS (UPDATE ' +
        table +
        ' SET ' +
        field +
        '=$1,"updatedAt"=now() WHERE id=$2 AND ' +
        field +
        '=$3 RETURNING id) SELECT id FROM changed',
      [from, id, to],
    );
    if (rows.length !== 1) {
      throw new ConflictException('CRM relationship changed after merge');
    }
  }
}
