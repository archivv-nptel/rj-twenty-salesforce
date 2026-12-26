import { BadRequestException } from '@nestjs/common';
export function scaledInteger(value: number, places: number) {
  if (!Number.isFinite(value) || value <= 0) {
    throw new BadRequestException('Expected a positive finite decimal');
  }
  const [decimal, power = '0'] = String(value).toLowerCase().split('e');
  const [whole, fraction = ''] = decimal.split('.');
  const exponent = places + Number(power) - fraction.length;
  if (exponent < 0 || exponent > 20) {
    throw new BadRequestException('Unsupported decimal precision');
  }
  return BigInt(whole + fraction) * BigInt(10) ** BigInt(exponent);
}

export function convertCents(amount: number, rate: number) {
  const divisor = BigInt(1000000000000);
  const cents = Number(
    (scaledInteger(amount, 6) * scaledInteger(rate, 8) + divisor / BigInt(2)) /
      divisor,
  );
  if (!Number.isSafeInteger(cents)) {
    throw new BadRequestException('Amount exceeds the safe range');
  }
  return cents;
}
