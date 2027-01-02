import { ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { createHash } from 'node:crypto';

export const scopedId = (tenant: string, id: string) =>
  createHash('sha256')
    .update(JSON.stringify([tenant, id]))
    .digest('hex');
export async function spice<T>(
  method: 'permissions/check' | 'relationships/write',
  body: unknown,
  output: z.ZodType<T>,
) {
  const url = process.env.R26_SPICEDB_HTTP_URL;
  const token = process.env.R26_SPICEDB_TOKEN;
  try {
    if (!url || !token?.trim()) {
      throw new Error();
    }
    const base = new URL(url);
    if (
      base.protocol !== 'https:' ||
      base.username ||
      base.password ||
      base.search ||
      base.hash
    ) {
      throw new Error();
    }
    const response = await fetch(new URL('/v1/' + method, base), {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3500),
    });
    if (!response.ok) {
      throw new Error();
    }
    return output.parse(await response.json());
  } catch {
    throw new ServiceUnavailableException('R22 authorization unavailable');
  }
}
export const decision = z.object({
  permissionship: z.enum([
    'PERMISSIONSHIP_HAS_PERMISSION',
    'PERMISSIONSHIP_NO_PERMISSION',
    'PERMISSIONSHIP_CONDITIONAL_PERMISSION',
  ]),
  checkedAt: z.object({ token: z.string().min(1) }),
});
import {
  type RebacTupleInput,
  type CheckRebacPermissionInput,
} from './f09-rebac-isolation.schema';
export const relationship = (
  scope: string,
  t: RebacTupleInput | CheckRebacPermissionInput,
) => ({
  resource: { objectType: t.objectType, objectId: scopedId(scope, t.objectId) },
  relation: t.relation,
  subject: {
    object: {
      objectType: t.subjectType,
      objectId: scopedId(scope, t.subjectId),
    },
    ...('subjectRelation' in t && t.subjectRelation
      ? { optionalRelation: t.subjectRelation }
      : {}),
  },
});
export async function publishRelationships(
  scope: string,
  tuples: RebacTupleInput[],
) {
  const result = await spice(
    'relationships/write',
    {
      updates: tuples.map((t) => ({
        operation: 'OPERATION_TOUCH',
        relationship: relationship(scope, t),
      })),
    },
    z.object({ writtenAt: z.object({ token: z.string().min(1) }) }),
  );
  return result.writtenAt.token;
}
