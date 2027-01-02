import { ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { scaledInteger } from './fx-cents';

export const rateKeySchema = z.object({
  fxRateSource: z.enum(['ECB', 'FED']),
  sourceCurrency: z
    .string()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/),
  baseCurrency: z
    .string()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/),
  fxRateDate: z.iso.date(),
});
export type RateKey = z.infer<typeof rateKeySchema>;
export function validateFeedRate(key: RateKey, body: unknown) {
  const parsed = rateKeySchema
    .extend({ lockedFxRate: z.number().positive().lt(1e12) })
    .strict()
    .parse(body);
  if (
    parsed.fxRateDate !== key.fxRateDate ||
    parsed.fxRateSource !== key.fxRateSource ||
    parsed.sourceCurrency !== key.sourceCurrency ||
    parsed.baseCurrency !== key.baseCurrency
  ) {
    throw new Error('FX quote mismatch');
  }
  scaledInteger(parsed.lockedFxRate, 8);
  return parsed.lockedFxRate;
}
type QuoteTransport = (url: URL, options: RequestInit) => Promise<Response>;
async function readRate(
  key: RateKey,
  endpoint: string,
  transport: QuoteTransport,
) {
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Invalid feed');
  }
  for (const [name, value] of Object.entries(key)) {
    url.searchParams.set(name, value);
  }
  const response = await transport(url, {
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
    headers: { accept: 'application/json' },
  });
  if (!response.ok || !response.body) {
    throw new Error('Missing quote');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > 16384) {
      throw new Error('Oversize quote');
    }
    chunks.push(Buffer.from(chunk));
  }
  return validateFeedRate(
    key,
    JSON.parse(Buffer.concat(chunks).toString('utf8')),
  );
}
export async function fetchDatedRate(
  key: RateKey,
  sources: readonly (string | undefined)[] = [
    process.env.R26_FX_FEED_URL,
    process.env.R26_FX_FALLBACK_URL,
  ],
  transport: QuoteTransport = fetch,
) {
  for (const endpoint of new Set(sources)) {
    if (!endpoint) {
      continue;
    }
    try {
      return await readRate(key, endpoint, transport);
    } catch {
      continue;
    }
  }
  throw new ServiceUnavailableException({
    code: 'FX_RATE_UNAVAILABLE',
    retryable: true,
    message: 'Dated quote unavailable',
  });
}

export const dailyQuoteSchema = rateKeySchema
  .pick({ fxRateSource: true, fxRateDate: true })
  .extend({
    pairs: z
      .array(
        rateKeySchema
          .pick({ sourceCurrency: true, baseCurrency: true })
          .strict(),
      )
      .min(1)
      .max(16),
  })
  .strict();
export type DailyQuoteRequest = z.infer<typeof dailyQuoteSchema>;
