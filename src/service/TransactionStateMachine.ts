/**
 * TransactionStateMachine — Banking-Grade Deposit & Withdrawal Lifecycle Engine.
 * States: CREATED -> PENDING -> CONFIRMING -> COMPLETED
 * Guarded transitions: FAILED, EXPIRED, CANCELLED, UNDER_REVIEW.
 * Integrates with DoubleEntryLedgerService for two-phase Hold & Release.
 * Invariant: Balances derived only via double-entry postings. Exact decimal arithmetic.
 */

import crypto from 'node:crypto';
import { assertSupportedAsset, parseAmount, formatAmount } from '../domain/amount.js';
import type { SupportedAsset } from '../domain/types.js';
import { DoubleEntryLedgerService } from './DoubleEntryLedgerService.js';

export type TxState =
  | 'CREATED'
  | 'PENDING'
  | 'CONFIRMING'
  | 'COMPLETED'
  | 'FAILED'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'UNDER_REVIEW';

export type TxType = 'DEPOSIT' | 'WITHDRAWAL' | 'INTERNAL_TRANSFER';

export interface ManagedTransaction {
  id: string;
  idempotencyKey: string;
  userId: string;
  type: TxType;
  asset: SupportedAsset;
  amount: string; // Exact decimal string
  fee: string; // Exact decimal string
  state: TxState;
  destinationAddress?: string;
  txHash?: string;
  requiredConfirmations: number;
  currentConfirmations: number;
  holdJournalId?: string;
  settleJournalId?: string;
  createdAt: number;
  updatedAt: number;
  expiresAt?: number;
  failureReason?: string;
  auditTrail: Array<{ from: TxState; to: TxState; timestamp: number; reason?: string }>;
}

export class TransactionStateMachine {
  private transactions = new Map<string, ManagedTransaction>();
  private chainTransactions = new Map<string, string>();
  private idempotencyMap = new Map<string, string>(); // idempotencyKey -> txId
  private ledger: DoubleEntryLedgerService;

  constructor(ledger: DoubleEntryLedgerService) {
    this.ledger = ledger;
  }

  /**
   * 1. Initiates a Transaction in CREATED state with idempotency check
   */
  public createTransaction(params: {
    idempotencyKey: string;
    userId: string;
    type: TxType;
    asset: SupportedAsset;
    amount: string;
    fee?: string;
    destinationAddress?: string;
    ttlMs?: number;
    requiredConfirmations?: number;
    now?: number;
  }): ManagedTransaction {
    const now = params.now ?? Date.now();

    assertSupportedAsset(params.asset);
    if (!params.userId?.trim() || !params.idempotencyKey?.trim()) throw new Error('User and idempotency key required');
    if (!['DEPOSIT', 'WITHDRAWAL'].includes(params.type)) throw new Error('Unsupported transaction type');
    const amount = parseAmount(params.amount);
    const fee = parseAmount(params.fee ?? '0', true);
    if (params.type === 'DEPOSIT' && fee !== 0n) throw new Error('Deposit fee is unsupported');
    const requiredConfirmations = params.requiredConfirmations ?? (params.asset === 'BTC' ? 2 : 12);
    if (!Number.isSafeInteger(requiredConfirmations) || requiredConfirmations < 1) throw new Error('Invalid confirmation threshold');
    if (params.ttlMs !== undefined && (!Number.isSafeInteger(params.ttlMs) || params.ttlMs <= 0)) throw new Error('Invalid TTL');

    const idem = JSON.stringify([params.userId, params.idempotencyKey]);
    const existingId = this.idempotencyMap.get(idem);
    if (existingId) {
      const existing = this.transactions.get(existingId)!;
      if (existing.type !== params.type || existing.asset !== params.asset ||
          parseAmount(existing.amount) !== amount || parseAmount(existing.fee, true) !== fee ||
          existing.destinationAddress !== params.destinationAddress || existing.requiredConfirmations !== requiredConfirmations ||
          (existing.expiresAt === undefined ? undefined : existing.expiresAt - existing.createdAt) !== params.ttlMs) {
        throw new Error('Idempotency conflict');
      }
      return structuredClone(existing);
    }

    const txId = `tx_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    const tx: ManagedTransaction = {
      id: txId,
      idempotencyKey: params.idempotencyKey,
      userId: params.userId,
      type: params.type,
      asset: params.asset,
      amount: params.amount,
      fee: params.fee ?? '0.0',
      state: 'CREATED',
      destinationAddress: params.destinationAddress,
      requiredConfirmations,
      currentConfirmations: 0,
      createdAt: now,
      updatedAt: now,
      expiresAt: params.ttlMs ? now + params.ttlMs : undefined,
      auditTrail: [{ from: 'CREATED', to: 'CREATED', timestamp: now, reason: 'Transaction initialized' }],
    };

    // If withdrawal, place double-entry HOLD immediately
    if (params.type === 'WITHDRAWAL') {
      const holdJournal = this.ledger.recordJournal({
        referenceId: `hold-${txId}`,
        eventType: 'WITHDRAWAL',
        description: `Hold funds for withdrawal ${txId}`,
        postings: [
          { accountCode: '2101', userId: params.userId, asset: params.asset, direction: 'DEBIT', amount: formatAmount(amount + fee) },
          { accountCode: '2102', userId: params.userId, asset: params.asset, direction: 'CREDIT', amount: formatAmount(amount + fee) },
        ],
      });
      tx.holdJournalId = holdJournal.journalId;
    }

    this.transactions.set(txId, tx);
    this.idempotencyMap.set(idem, txId);
    return structuredClone(tx);
  }

  /**
   * 2. Transitions to PENDING (submitted to queue/network)
   */
  public transitionToPending(txId: string, now = Date.now()): ManagedTransaction {
    const tx = this.getTx(txId);
    this.assertTransition(tx.state, ['CREATED', 'UNDER_REVIEW'], 'PENDING');

    this.recordTransition(tx, 'PENDING', now, 'Submitted to network/processing queue');
    return structuredClone(tx);
  }

  /**
   * 3. Flags for Compliance / Risk Review
   */
  public flagForReview(txId: string, reason: string, now = Date.now()): ManagedTransaction {
    const tx = this.getTx(txId);
    this.assertTransition(tx.state, ['CREATED', 'PENDING'], 'UNDER_REVIEW');

    this.recordTransition(tx, 'UNDER_REVIEW', now, reason);
    return structuredClone(tx);
  }

  /**
   * 4. User-Initiated Cancellation (Guarded: only allowed while in CREATED or PENDING)
   */
  public cancelTransaction(txId: string, userId: string, now = Date.now()): ManagedTransaction {
    const tx = this.getTx(txId);
    if (tx.userId !== userId) throw new Error('Unauthorized: User does not own this transaction');
    this.assertTransition(tx.state, ['CREATED', 'PENDING'], 'CANCELLED');
    if (tx.txHash) throw new Error('Cannot cancel after broadcast');

    // If withdrawal had a hold, reverse the hold back to client spot balance
    if (tx.type === 'WITHDRAWAL' && tx.holdJournalId) {
      this.ledger.recordJournal({
        referenceId: `rev-hold-${tx.id}`,
        eventType: 'WITHDRAWAL',
        description: `Release hold for cancelled withdrawal ${tx.id}`,
        postings: [
          { accountCode: '2102', userId: tx.userId, asset: tx.asset, direction: 'DEBIT', amount: this.holdAmount(tx) },
          { accountCode: '2101', userId: tx.userId, asset: tx.asset, direction: 'CREDIT', amount: this.holdAmount(tx) },
        ],
      });
    }

    this.recordTransition(tx, 'CANCELLED', now, 'Cancelled by user before broadcast');
    return structuredClone(tx);
  }

  /**
   * 5. Transitions to CONFIRMING upon broadcast or incoming block detection
   */
  public transitionToConfirming(txId: string, txHash: string, confirmations = 1, now = Date.now()): ManagedTransaction {
    const tx = this.getTx(txId);
    this.assertTransition(tx.state, ['PENDING', 'CONFIRMING'], 'CONFIRMING');

    if (!txHash?.trim() || !Number.isSafeInteger(confirmations) || confirmations < 0) throw new Error('Invalid chain confirmation');
    if (tx.txHash && tx.txHash !== txHash) throw new Error('Transaction hash changed; requires reconciliation');
    if (confirmations < tx.currentConfirmations) throw new Error('Confirmation regression; requires reconciliation');
    const chainKey = JSON.stringify([tx.asset, txHash]);
    const known = this.chainTransactions.get(chainKey);
    if (known && known !== tx.id) throw new Error('Chain transaction already associated with another transaction');
    this.chainTransactions.set(chainKey, tx.id);
    tx.txHash = txHash;
    tx.currentConfirmations = confirmations;
    this.recordTransition(tx, 'CONFIRMING', now, `Confirmations updated: ${confirmations}/${tx.requiredConfirmations}`);

    // Auto-complete if confirmations reached
    if (tx.currentConfirmations >= tx.requiredConfirmations) {
      return this.completeTransaction(txId, now);
    }
    return structuredClone(tx);
  }

  /**
   * 6. Transitions to COMPLETED: posts final settlement ledger entries
   */
  public completeTransaction(txId: string, now = Date.now()): ManagedTransaction {
    const tx = this.getTx(txId);
    this.assertTransition(tx.state, ['CONFIRMING'], 'COMPLETED');
    if (!tx.txHash || tx.currentConfirmations < tx.requiredConfirmations) throw new Error('Required confirmations not met');

    if (tx.type === 'DEPOSIT') {
      const settleJournal = this.ledger.processDeposit({
        txHash: tx.txHash, userId: tx.userId, asset: tx.asset, amount: tx.amount,
      });
      tx.settleJournalId = settleJournal.journalId;
    } else if (tx.type === 'WITHDRAWAL') {
      // Withdrawal Settlement: Debit Locked Margin (2102) -> Credit Hot Vault (1102)
      const vaultAccount = tx.asset === 'BTC' ? '1101' : tx.asset === 'ONXC' ? '1103' : tx.asset === 'EUR' ? '1301' : '1102';
      const settleJournal = this.ledger.recordJournal({
        referenceId: `settle-wth-${tx.id}`,
        eventType: 'WITHDRAWAL',
        description: `Settled on-chain withdrawal ${tx.id}`,
        postings: [
          { accountCode: '2102', userId: tx.userId, asset: tx.asset, direction: 'DEBIT', amount: this.holdAmount(tx) },
          { accountCode: vaultAccount, asset: tx.asset, direction: 'CREDIT', amount: tx.amount },
          ...(parseAmount(tx.fee, true) > 0n ? [{ accountCode: '4101', asset: tx.asset, direction: 'CREDIT' as const, amount: tx.fee }] : []),
        ],
      });
      tx.settleJournalId = settleJournal.journalId;
    }

    this.recordTransition(tx, 'COMPLETED', now, 'Transaction finalized and settled');
    return structuredClone(tx);
  }

  /**
   * 7. Fail Transaction (Reverses any holds)
   */
  public failTransaction(txId: string, reason: string, now = Date.now()): ManagedTransaction {
    const tx = this.getTx(txId);
    this.assertTransition(tx.state, ['CREATED', 'PENDING', 'UNDER_REVIEW'], 'FAILED');
    if (tx.txHash) throw new Error('Cannot release funds after broadcast');

    if (tx.type === 'WITHDRAWAL' && tx.holdJournalId && !tx.settleJournalId) {
      this.ledger.recordJournal({
        referenceId: `fail-rev-${tx.id}`,
        eventType: 'WITHDRAWAL',
        description: `Reversal of hold for failed withdrawal ${tx.id}: ${reason}`,
        postings: [
          { accountCode: '2102', userId: tx.userId, asset: tx.asset, direction: 'DEBIT', amount: this.holdAmount(tx) },
          { accountCode: '2101', userId: tx.userId, asset: tx.asset, direction: 'CREDIT', amount: this.holdAmount(tx) },
        ],
      });
    }

    tx.failureReason = reason;
    this.recordTransition(tx, 'FAILED', now, reason);
    return structuredClone(tx);
  }

  public getTransaction(txId: string): ManagedTransaction | undefined {
    const tx = this.transactions.get(txId);
    return tx && structuredClone(tx);
  }

  private holdAmount(tx: ManagedTransaction): string {
    return formatAmount(parseAmount(tx.amount) + parseAmount(tx.fee, true));
  }

  private getTx(txId: string): ManagedTransaction {
    const tx = this.transactions.get(txId);
    if (!tx) throw new Error(`Transaction ${txId} not found`);
    return tx;
  }

  private assertTransition(current: TxState, allowedFrom: TxState[], target: TxState): void {
    if (!allowedFrom.includes(current)) {
      throw new Error(`Invalid state transition from ${current} to ${target}`);
    }
  }

  private recordTransition(tx: ManagedTransaction, to: TxState, timestamp: number, reason?: string): void {
    tx.auditTrail.push({ from: tx.state, to, timestamp, reason });
    tx.state = to;
    tx.updatedAt = timestamp;
  }
}
