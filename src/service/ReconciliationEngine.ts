/**
 * OENEXA Banking-Grade Continuous Reconciliation Engine
 * Automatically reconciles internal double-entry ledger postings against
 * physical on-chain node and MPC custody vault balances.
 * Emits audit proofs and enforces circuit-breaker trip on un-reconciled drift.
 * Conforms to Inviolable Law 7 (< 385 LOC).
 */

import crypto from 'node:crypto';
import { displayAmount, parseAmount } from '../domain/amount.js';
import type { SupportedAsset } from '../domain/types.js';
import type { DoubleEntryLedgerService } from './DoubleEntryLedgerService.js';
import type { MpcVaultService } from './MpcVaultService.js';

export interface ReconciliationReport {
  reconciliationId: string;
  asset: SupportedAsset;
  ledgerAssetBalance: number;
  physicalVaultBalance: number;
  delta: number;
  isBalanced: boolean;
  circuitBreakerTripped: boolean;
  timestamp: string;
  auditHash: string;
}

export class ReconciliationEngine {
  private ledger: DoubleEntryLedgerService;
  private mpcVault: MpcVaultService;
  private reports: ReconciliationReport[] = [];
  private circuitBreakers = new Map<SupportedAsset, boolean>();

  constructor(ledger: DoubleEntryLedgerService, mpcVault: MpcVaultService) {
    this.ledger = ledger;
    this.mpcVault = mpcVault;
  }

  /**
   * Performs an atomic reconciliation sweep for an asset
   */
  public reconcileAsset(asset: SupportedAsset, physicalVaultBalance: number): ReconciliationReport {
    // Total assets recorded on ledger (Account codes starting with '11' or '12')
    if (!Number.isFinite(physicalVaultBalance) || physicalVaultBalance < 0) throw new Error('Invalid observed balance');
    const ledgerUnits = this.ledger.getVaultAssetUnits(asset);
    const physicalUnits = parseAmount(physicalVaultBalance.toFixed(8), true);
    const difference = ledgerUnits - physicalUnits;
    const ledgerAssetBalance = displayAmount(ledgerUnits);
    const delta = displayAmount(difference < 0n ? -difference : difference);
    const isBalanced = difference === 0n;
    const circuitBreakerTripped = !isBalanced;

    if (circuitBreakerTripped) {
      this.circuitBreakers.set(asset, true);
    } else {
      this.circuitBreakers.set(asset, false);
    }

    const reconciliationId = `rec_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const timestamp = new Date().toISOString();

    const auditHash = crypto.createHash('sha256')
      .update(`${reconciliationId}:${asset}:${ledgerAssetBalance}:${physicalVaultBalance}:${isBalanced}:${timestamp}`)
      .digest('hex');

    const report: ReconciliationReport = {
      reconciliationId,
      asset,
      ledgerAssetBalance,
      physicalVaultBalance,
      delta: parseFloat(delta.toFixed(8)),
      isBalanced,
      circuitBreakerTripped,
      timestamp,
      auditHash,
    };

    this.reports.unshift(report);
    return report;
  }

  /**
   * Asserts whether withdrawals are permitted or halted due to circuit breaker trip
   */
  public isWithdrawalPermitted(asset: SupportedAsset): boolean {
    return this.circuitBreakers.get(asset) === false;
  }

  /**
   * Resets circuit breaker after human compliance/auditor review
   */
  public resetCircuitBreaker(asset: SupportedAsset, auditorAuthorizationKey: string): boolean {
    // No trusted auditor authorization integration exists; never accept arbitrary strings.
    throw new Error('Unauthorized: auditor authorization provider unavailable');
  }

  public getLatestReports(): ReconciliationReport[] {
    return this.reports.slice(0, 50);
  }

}
