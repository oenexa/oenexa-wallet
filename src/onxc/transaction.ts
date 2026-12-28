import { createHash, createPublicKey, verify } from 'node:crypto';
import { normalize32, ONXC_TESTNET_CHAIN_ID, TRANSFER_GAS, uint64, MAX_UINT64 } from './units.js';

/** Protocol pinned to oenexa-node 498e978839c0fa0cc282a86f78212e572a5e7dc5.
 * See internal/core/transaction.go, tx_codec.go, types.go and sdk/typescript/src/tx.ts.
 * Native transfer only; no contracts, mainnet, shielded operations, memo or arbitrary payloads.
 */
export interface TransferIntent {
  from: string;
  to: string;
  nonce: string;
  amountNano: string;
  gasPriceNano: string;
  timestampNs: string;
  publicKey: Buffer;
}
export interface SignedTransfer { raw: Buffer; hash: string; signature: Buffer }
const MAGIC = Buffer.from('ONXTX01');
const KEY_LENGTH = 1952;
const SIGNATURE_LENGTH = 3309;
// RFC 9881 ML-DSA-65 SubjectPublicKeyInfo (id-ml-dsa-65, absent parameters).
const SPKI_PREFIX = Buffer.from('308207b2300b0609608648016503040312038207a100', 'hex');

export function publicKeyObject(raw: Buffer) {
  if (!Buffer.isBuffer(raw) || raw.length !== KEY_LENGTH) throw new Error('Invalid ML-DSA-65 public key length');
  const key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), type: 'spki', format: 'der' });
  if (String(key.asymmetricKeyType) !== 'ml-dsa-65') throw new Error('Unexpected public key algorithm');
  return key;
}
export function addressFromPublicKey(raw: Buffer): string {
  publicKeyObject(raw);
  return createHash('sha3-256').update(raw).digest('hex');
}
function be64(n: bigint): Buffer { const b = Buffer.alloc(8); b.writeBigUInt64BE(n); return b; }
function field(b: Buffer): Buffer { const n = Buffer.alloc(4); n.writeUInt32BE(b.length); return Buffer.concat([n, b]); }

function transferFields(intent: TransferIntent): Buffer {
  const from = normalize32(intent.from), to = normalize32(intent.to);
  if (from === to || from !== addressFromPublicKey(intent.publicKey)) throw new Error('Sender key/address mismatch or self-transfer');
  const amount = uint64(intent.amountNano, true), price = uint64(intent.gasPriceNano, true);
  const ts = uint64(intent.timestampNs, true);
  if (ts > (1n << 63n) - 1n || price * TRANSFER_GAS + amount > MAX_UINT64) throw new Error('Transaction range exceeded');
  return Buffer.concat([
    Buffer.from([1,1]), be64(ONXC_TESTNET_CHAIN_ID), be64(uint64(intent.nonce)),
    Buffer.from(from,'hex'), Buffer.from(to,'hex'), be64(amount), be64(TRANSFER_GAS), be64(price), be64(ts),
  ]);
}
export function signingPayload(intent: TransferIntent): Buffer {
  return Buffer.concat([transferFields(intent), field(Buffer.alloc(0)), intent.publicKey]);
}
export function verifyAndEncodeTransfer(intent: TransferIntent, signature: Buffer): SignedTransfer {
  const payload = signingPayload(intent);
  if (!Buffer.isBuffer(signature) || signature.length !== SIGNATURE_LENGTH ||
      !verify(null, payload, publicKeyObject(intent.publicKey), signature)) throw new Error('Invalid native ONXC signature');
  const hash = createHash('sha3-256').update(payload).update(signature).digest();
  const raw = Buffer.concat([MAGIC, transferFields(intent), field(Buffer.alloc(0)), field(intent.publicKey), field(signature), hash]);
  return { raw, hash: hash.toString('hex'), signature: Buffer.from(signature) };
}
