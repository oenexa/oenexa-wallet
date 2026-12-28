import type { SupportedAsset } from './types.js';

/** Existing ledger contract: 8 fixed decimal places (not chain-native units). */
export const SCALE = 100_000_000n;
const ASSETS = new Set<string>(['ONXC', 'USDT', 'BTC', 'ETH', 'EUR']);

export function assertSupportedAsset(asset: unknown): asserts asset is SupportedAsset {
  if (typeof asset !== 'string' || !ASSETS.has(asset)) throw new Error('Unsupported asset');
}

export function parseAmount(value: unknown, allowZero = false): bigint {
  if (typeof value !== 'string' || value.trim() !== value || !/^(?:0|[1-9][0-9]{0,29})(?:\.[0-9]{1,8})?$/.test(value)) {
    throw new Error('Invalid amount: expected a decimal string with at most 8 fractional digits');
  }
  const [whole, fraction = ''] = value.split('.');
  const units = BigInt(whole) * SCALE + BigInt(fraction.padEnd(8, '0'));
  if (!allowZero && units === 0n) throw new Error('Invalid amount: must be greater than zero');
  return units;
}

export function formatAmount(units: bigint): string {
  const sign = units < 0n ? '-' : '';
  const abs = units < 0n ? -units : units;
  return sign + (abs / SCALE).toString() + '.' + (abs % SCALE).toString().padStart(8, '0');
}

/** Compatibility for display-only callers. Never use for authorization/accounting. */
export function displayAmount(units: bigint): number {
  if (units > BigInt(Number.MAX_SAFE_INTEGER) || units < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error('Balance exceeds safe numeric display range; use exact decimal amount');
  }
  return Number(units) / Number(SCALE);
}
