import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  AttributionTouchpointSchema,
  type CreateMultiTouchAttributionInput,
} from './f61-multi-touch-attribution.schema';

// Reparse in schema order because JSONB does not preserve object key order.
export function attributionReceiptMessage(
  tenantId: string,
  input: Pick<
    CreateMultiTouchAttributionInput,
    'dealId' | 'accountId' | 'touchpoints'
  >,
  expires: number,
) {
  return JSON.stringify([
    'r26.f61.consent.v1',
    tenantId,
    input.accountId,
    input.dealId,
    expires,
    input.touchpoints.map((touch) => AttributionTouchpointSchema.parse(touch)),
  ]);
}

export function verifyAttributionReceipt(
  tenantId: string,
  input: CreateMultiTouchAttributionInput,
) {
  const key = process.env.R26_ATTRIBUTION_RECEIPT_SECRET;
  if (
    !key ||
    Buffer.byteLength(key.trim()) < 32 ||
    key === process.env.R26_SIGNING_SECRET ||
    key === process.env.R26_ENCRYPTION_KEY
  ) {
    throw new ServiceUnavailableException('Attribution issuer unavailable');
  }
  const match = /^v1\.(\d{10})\.([0-9a-f]{64})$/.exec(input.consentReceiptId);
  if (!match || Number(match[1]) * 1000 <= Date.now()) {
    throw new ForbiddenException('Missing or expired attribution grant');
  }
  const expected = createHmac('sha256', key)
    .update(attributionReceiptMessage(tenantId, input, Number(match[1])))
    .digest();
  if (!timingSafeEqual(expected, Buffer.from(match[2], 'hex'))) {
    throw new ForbiddenException(
      'Attribution receipt does not match the source events',
    );
  }
}
