/**
 * Isolated custody prototype. No chain address derivation, private-key storage or
 * transaction signing. Verified independent ML-DSA approvals are NOT MPC/TSS.
 */
import { randomUUID } from 'node:crypto';
import type { SupportedAsset } from '../domain/types.js';
import { assertSupportedAsset, parseAmount, formatAmount } from '../domain/amount.js';
import {
  PostQuantumAuthorization, type ApprovalRole, type WithdrawalIntent,
} from '../security/PostQuantumAuthorization.js';

export type VaultTier = 'HOT' | 'WARM' | 'COLD';

export interface DerivedDepositAddress {
  asset: SupportedAsset;
  network: string;
  address: string;
  derivationPath: string;
  postQuantumKeyBinding?: string;
  createdTimestamp: string;
  simulated: true;
}

export interface MpcSigningSession extends WithdrawalIntent {
  asset: SupportedAsset;
  tier: VaultTier;
  threshold: number;
  totalShares: number;
  collectedShares: ApprovalRole[];
  status: 'INITIATED' | 'QUORUM_REACHED' | 'REJECTED';
  /** A transaction hash must come from an actual chain adapter, never this prototype. */
  txHash?: never;
}

const policies: Record<VaultTier, { limit: bigint; kyc: number; delay: number }> = {
  HOT: { limit: parseAmount('10000'), kyc: 1, delay: 0 },
  WARM: { limit: parseAmount('100000'), kyc: 2, delay: 3600_000 },
  COLD: { limit: parseAmount('5000000'), kyc: 3, delay: 86400_000 },
};

export class MpcVaultService {
  private readonly userAddresses = new Map<string, DerivedDepositAddress>();
  private readonly sessions = new Map<string, MpcSigningSession>();

  constructor(private readonly authorization = new PostQuantumAuthorization()) {}

  public deriveDepositAddress(userId: string, asset: SupportedAsset): DerivedDepositAddress {
    if (!userId?.trim()) throw new Error('User ID required');
    assertSupportedAsset(asset);
    const key = JSON.stringify([userId, asset]);
    let record = this.userAddresses.get(key);
    if (!record) {
      record = {
        asset, network: 'SIMULATION_ONLY', address: 'demo_' + randomUUID(),
        derivationPath: 'not-derived', createdTimestamp: new Date().toISOString(), simulated: true,
      };
      this.userAddresses.set(key, record);
    }
    return structuredClone(record);
  }

  /** Demonstration tier limits are in asset units; production needs trusted fiat valuations. */
  public initiateWithdrawalSession(params: {
    userId: string; asset: SupportedAsset; amount: string; destination: string; userKycTier: number;
  }): MpcSigningSession {
    assertSupportedAsset(params.asset);
    const amount = parseAmount(params.amount);
    if (!params.userId?.trim() || !params.destination?.trim()) throw new Error('User and destination required');
    const tier: VaultTier = amount <= policies.HOT.limit ? 'HOT' : amount <= policies.WARM.limit ? 'WARM' : 'COLD';
    const policy = policies[tier];
    if (amount > policy.limit) throw new Error('Tier maximum exceeded');
    if (!Number.isSafeInteger(params.userKycTier) || params.userKycTier < policy.kyc) throw new Error('Tier policy violation: insufficient KYC tier');
    const notBefore = Date.now() + policy.delay;
    const session: MpcSigningSession = {
      sessionId: randomUUID(), userId: params.userId, asset: params.asset,
      amount: formatAmount(amount), destination: params.destination, tier, notBefore,
      expiresAt: notBefore + 15 * 60_000, threshold: 2, totalShares: 3,
      collectedShares: [], status: 'INITIATED',
    };
    this.sessions.set(session.sessionId, session);
    return structuredClone(session);
  }

  /** Compatibility name: accepts a full independent signature, never an MPC share. */
  public submitKeyShare(sessionId: string, role: ApprovalRole, signature?: Buffer): MpcSigningSession {
    const session = this.sessions.get(sessionId);
    if (!session || session.status !== 'INITIATED') throw new Error('Approval session unavailable');
    const now = Date.now();
    if (now < session.notBefore || now >= session.expiresAt) throw new Error('Approval outside valid time window');
    if (!signature || !this.authorization.verify(session, role, signature)) throw new Error('Invalid or unconfigured ML-DSA-65 approval');
    if (session.collectedShares.includes(role)) throw new Error('Duplicate approval');
    session.collectedShares.push(role);
    if (session.collectedShares.length >= session.threshold) session.status = 'QUORUM_REACHED';
    return structuredClone(session);
  }

  public evaluateVaultSweep(currentHotBalanceUSD: number): {
    needsSweep: boolean; excessToWarm: number; targetTier: VaultTier;
  } {
    if (!Number.isFinite(currentHotBalanceUSD) || currentHotBalanceUSD < 0) throw new Error('Invalid vault balance');
    const excess = Math.max(0, currentHotBalanceUSD - 500_000);
    return { needsSweep: excess > 0, excessToWarm: excess, targetTier: excess > 0 ? 'WARM' : 'HOT' };
  }
}
