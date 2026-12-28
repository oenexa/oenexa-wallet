export const ONXC_TESTNET_CHAIN_ID = 2n;
export const MAX_UINT64 = (1n << 64n) - 1n;
export const ONXC_DECIMALS = 9;
export const TRANSFER_GAS = 21n;
export function uint64(value: unknown, positive = false): bigint {
  if (typeof value !== 'string' || value.trim() !== value || !/^(?:0|[1-9][0-9]{0,19})$/.test(value)) throw new Error('Expected canonical uint64 decimal string');
  const n = BigInt(value);
  if (n > MAX_UINT64 || (positive && n === 0n)) throw new Error('Invalid uint64 range');
  return n;
}
export function hexUint64(value: unknown): bigint {
  if (typeof value !== 'string' || !/^0x[0-9a-f]{1,16}$/i.test(value)) throw new Error('Expected uint64 hex string');
  return BigInt(value);
}
export function normalize32(value: unknown): string {
  if (typeof value !== 'string' || !/^(?:0x)?[0-9a-f]{64}$/i.test(value)) throw new Error('Expected native 32-byte ONXC hex');
  const normalized = value.replace(/^0x/i, '').toLowerCase();
  if (/^0+$/.test(normalized)) throw new Error('Zero address/hash rejected');
  return normalized;
}
export function checkedOwner(owner: unknown): string {
  if (typeof owner !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(owner)) throw new Error('Invalid owner id');
  return owner;
}
