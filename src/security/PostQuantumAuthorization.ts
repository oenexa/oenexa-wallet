import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';

export const PQ_SIGNATURE_ALGORITHM = 'ml-dsa-65';
export type ApprovalRole = 'EXCHANGE_KMS' | 'CO_SIGNER_POLICY' | 'DISASTER_RECOVERY_CUSTODIAN';

const roles: ApprovalRole[] = ['EXCHANGE_KMS', 'CO_SIGNER_POLICY', 'DISASTER_RECOVERY_CUSTODIAN'];

export interface WithdrawalIntent {
  sessionId: string;
  userId: string;
  asset: string;
  amount: string;
  destination: string;
  tier: string;
  notBefore: number;
  expiresAt: number;
}

/** Versioned, ordered encoding. Sign this exact byte sequence using a trusted external signer. */
export function approvalPayload(intent: WithdrawalIntent, role: ApprovalRole): Buffer {
  return Buffer.from(JSON.stringify([
    'oenexa.wallet.withdrawal-approval.v1', PQ_SIGNATURE_ALGORITHM, role,
    intent.sessionId, intent.userId, intent.asset, intent.amount, intent.destination,
    intent.tier, intent.notBefore, intent.expiresAt,
  ]), 'utf8');
}

/**
 * Verifies independent ML-DSA-65 approvals via Node/OpenSSL. No private keys are
 * stored or generated here. These are policy approvals, not MPC/chain signatures.
 */
export class PostQuantumAuthorization {
  private readonly keys = new Map<ApprovalRole, KeyObject>();

  constructor(publicKeys?: Readonly<Record<ApprovalRole, string>>) {
    if (!publicKeys) return; // unavailable; deny every approval
    const fingerprints = new Set<string>();
    for (const role of roles) {
      const pem = publicKeys[role];
      if (typeof pem !== 'string' || !pem.startsWith('-----BEGIN PUBLIC KEY-----')) throw new Error('Public SPKI PEM required');
      const key = createPublicKey(pem);
      if (String(key.asymmetricKeyType) !== PQ_SIGNATURE_ALGORITHM) throw new Error('Expected ML-DSA-65 public key');
      const fingerprint = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
      if (fingerprints.has(fingerprint)) throw new Error('Approval roles must use distinct keys');
      fingerprints.add(fingerprint);
      this.keys.set(role, key);
    }
  }

  public get configured(): boolean {
    return this.keys.size === roles.length;
  }

  public verify(intent: WithdrawalIntent, role: ApprovalRole, signature: Buffer): boolean {
    const key = this.keys.get(role);
    if (!key || !Buffer.isBuffer(signature) || signature.length !== 3309) return false;
    try {
      return verify(null, approvalPayload(intent, role), key, signature);
    } catch {
      return false;
    }
  }
}
