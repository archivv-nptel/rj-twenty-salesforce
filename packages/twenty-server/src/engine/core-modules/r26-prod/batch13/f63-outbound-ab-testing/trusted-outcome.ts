import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
const event = z
  .object({
    source: z.enum(['R16', 'R25']),
    eventId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
    domain: z.hostname(),
    action: z.enum(['sent', 'reply', 'won']),
    timestamp: z.number().int(),
  })
  .strict();
export function verifyOutcome(
  tenant: string,
  id: string,
  body: unknown,
  signature: string | undefined,
) {
  const parsed = event.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestException('Invalid outcome');
  }
  const data = parsed.data;
  const secret = process.env['R26_' + data.source + '_OUTCOME_SECRET'];
  if (
    !secret ||
    secret.length < 32 ||
    !signature ||
    !/^[0-9a-f]{64}$/.test(signature) ||
    Math.abs(Date.now() - data.timestamp) > 300000
  ) {
    throw new ForbiddenException();
  }
  const expected = createHmac('sha256', secret)
    .update(JSON.stringify([tenant, id, data]))
    .digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) {
    throw new ForbiddenException();
  }
  return data;
}
