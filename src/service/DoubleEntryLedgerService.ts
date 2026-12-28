/**
 * OENEXA Banking-Grade Double-Entry Ledger Engine
 * Enforces strict financial accounting invariance:
 * For every journal entry J, SUM(Debits) === SUM(Credits) per asset.
 * Conforms to Inviolable Law 7 (< 385 LOC).
 */

import crypto from 'node:crypto';
import { assertSupportedAsset, parseAmount, formatAmount, displayAmount } from '../domain/amount.js';
import type { SupportedAsset } from '../domain/types.js';

export type PostingDirection = 'DEBIT' | 'CREDIT';
export type AccountCategory = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';

export interface ChartOfAccount {
  code: string;
  name: string;
  category: AccountCategory;
  normalBalance: PostingDirection;
}

export interface PostingInput {
  accountCode: string;
  userId?: string; // Optional: empty for exchange operating accounts
  asset: SupportedAsset;
  direction: PostingDirection;
  amount: string; // BigNumber representation
}

export interface LedgerPostingRecord extends PostingInput {
  postingId: string;
  journalId: string;
  timestamp: string;
}

export interface FinancialJournalRecord {
  journalId: string;
  referenceId: string; // Idempotency reference
  eventType: 'DEPOSIT' | 'WITHDRAWAL' | 'TRADE_FILL' | 'FEE' | 'SWEEP';
  description: string;
  postings: LedgerPostingRecord[];
  timestamp: string;
}

export class DoubleEntryLedgerService {
  private journals = new Map<string, FinancialJournalRecord>(); // journalId -> journal
  private referenceIndex = new Map<string, string>(); // referenceId -> journalId (idempotency)
  private postings: LedgerPostingRecord[] = [];
  private balances = new Map<string, bigint>();

  // Standard Banking Chart of Accounts
  public static readonly COA: Record<string, ChartOfAccount> = {
    '1101': { code: '1101', name: 'MPC Hot Vault - BTC', category: 'ASSET', normalBalance: 'DEBIT' },
    '1102': { code: '1102', name: 'MPC Hot Vault - ETH/USDT', category: 'ASSET', normalBalance: 'DEBIT' },
    '1103': { code: '1103', name: 'MPC Hot Vault - ONXC Native', category: 'ASSET', normalBalance: 'DEBIT' },
    '1201': { code: '1201', name: 'Institutional Cold Storage', category: 'ASSET', normalBalance: 'DEBIT' },
    '1301': { code: '1301', name: 'Bundesbank SEPA Clearing', category: 'ASSET', normalBalance: 'DEBIT' },
    '2101': { code: '2101', name: 'Client Spot Balances', category: 'LIABILITY', normalBalance: 'CREDIT' },
    '2102': { code: '2102', name: 'Client Locked Margin', category: 'LIABILITY', normalBalance: 'CREDIT' },
    '3101': { code: '3101', name: 'Proof-of-Reserves Capital', category: 'EQUITY', normalBalance: 'CREDIT' },
    '4101': { code: '4101', name: 'Spot Taker Fee Revenue', category: 'REVENUE', normalBalance: 'CREDIT' },
  };

  /**
   * Records an immutable, balanced multi-posting financial journal entry
   */
  public recordJournal(params: {
    referenceId: string;
    eventType: 'DEPOSIT' | 'WITHDRAWAL' | 'TRADE_FILL' | 'FEE' | 'SWEEP';
    description: string;
    postings: PostingInput[];
  }): FinancialJournalRecord {
    if (!params.referenceId || !Array.isArray(params.postings) || params.postings.length < 2) {
      throw new Error('Double-entry accounting requires a reference and at least two balanced postings.');
    }
    const assetTotals = new Map<SupportedAsset, { debit: bigint; credit: bigint }>();
    const changes = new Map<string, bigint>();
    for (const post of params.postings) {
      assertSupportedAsset(post.asset);
      const account = Object.hasOwn(DoubleEntryLedgerService.COA, post.accountCode)
        ? DoubleEntryLedgerService.COA[post.accountCode] : undefined;
      if (!account || !['DEBIT', 'CREDIT'].includes(post.direction)) throw new Error('Invalid ledger posting');
      if (account.category === 'LIABILITY' && !post.userId?.trim()) throw new Error('Client liability requires userId');
      if (account.category !== 'LIABILITY' && post.userId !== undefined) throw new Error('Operating account cannot have userId');
      const amount = parseAmount(post.amount);
      const totals = assetTotals.get(post.asset) ?? { debit: 0n, credit: 0n };
      if (post.direction === 'DEBIT') totals.debit += amount;
      else totals.credit += amount;
      assetTotals.set(post.asset, totals);
      const key = this.balanceKey(post.accountCode, post.asset, post.userId);
      changes.set(key, (changes.get(key) ?? 0n) + (post.direction === account.normalBalance ? amount : -amount));
    }
    for (const [asset, totals] of assetTotals) {
      if (totals.debit !== totals.credit) throw new Error(`Double-entry invariant violated for ${asset}`);
    }

    const existingId = this.referenceIndex.get(params.referenceId);
    if (existingId) {
      const existing = this.journals.get(existingId)!;
      const fingerprint = (p: PostingInput) => JSON.stringify([p.accountCode, p.userId ?? null, p.asset, p.direction, formatAmount(parseAmount(p.amount))]);
      if (existing.eventType !== params.eventType || JSON.stringify(existing.postings.map(fingerprint)) !== JSON.stringify(params.postings.map(fingerprint))) {
        throw new Error('Idempotency conflict: reference already used for different postings');
      }
      return structuredClone(existing);
    }

    // Check net changes before committing any posting. Both available and held client liabilities must stay nonnegative.
    for (const [key, change] of changes) {
      const [code] = JSON.parse(key) as [string];
      if (DoubleEntryLedgerService.COA[code].category === 'LIABILITY' && (this.balances.get(key) ?? 0n) + change < 0n) {
        throw new Error('Insufficient funds: client liability cannot become negative');
      }
    }

    // 3. Assemble and persist immutable records
    const journalId = `jnl_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const timestamp = new Date().toISOString();

    const createdPostings: LedgerPostingRecord[] = params.postings.map((p, idx) => ({
      ...p,
      postingId: `pst_${journalId}_${idx}`,
      journalId,
      timestamp,
    }));

    const journal: FinancialJournalRecord = {
      journalId,
      referenceId: params.referenceId,
      eventType: params.eventType,
      description: params.description,
      postings: createdPostings,
      timestamp,
    };

    this.journals.set(journalId, journal);
    this.referenceIndex.set(params.referenceId, journalId);
    this.postings.push(...createdPostings);
    for (const [key, delta] of changes) this.balances.set(key, (this.balances.get(key) ?? 0n) + delta);

    return structuredClone(journal);
  }

  /**
   * Helper: Standard Client Deposit (Debit Vault Asset, Credit Client Liability)
   */
  public processDeposit(params: {
    txHash: string;
    userId: string;
    asset: SupportedAsset;
    amount: string;
    vaultAccountCode?: string;
  }): FinancialJournalRecord {
    const vaultCode = params.vaultAccountCode || (params.asset === 'BTC' ? '1101' : params.asset === 'ONXC' ? '1103' : params.asset === 'EUR' ? '1301' : '1102');

    return this.recordJournal({
      referenceId: `dep_${params.txHash}`,
      eventType: 'DEPOSIT',
      description: `Deposit credit for user ${params.userId} via ${params.asset}`,
      postings: [
        {
          accountCode: vaultCode,
          asset: params.asset,
          direction: 'DEBIT', // Asset increases with Debit
          amount: params.amount,
        },
        {
          accountCode: '2101', // Client Spot Balance Liability
          userId: params.userId,
          asset: params.asset,
          direction: 'CREDIT', // Liability increases with Credit
          amount: params.amount,
        },
      ],
    });
  }

  /**
   * Helper: Standard Client Withdrawal (Debit Client Liability, Credit Vault Asset)
   */
  public processWithdrawal(params: {
    withdrawalId: string;
    userId: string;
    asset: SupportedAsset;
    amount: string;
    feeAmount?: string;
    vaultAccountCode?: string;
  }): FinancialJournalRecord {
    const amount = parseAmount(params.amount);
    const fee = parseAmount(params.feeAmount ?? '0', true);
    const totalDeducted = amount + fee;

    const vaultCode = params.vaultAccountCode || (params.asset === 'BTC' ? '1101' : params.asset === 'ONXC' ? '1103' : params.asset === 'EUR' ? '1301' : '1102');
    const postings: PostingInput[] = [
      {
        accountCode: '2101', // Client Spot Balance Liability
        userId: params.userId,
        asset: params.asset,
        direction: 'DEBIT', // Liability decreases with Debit
        amount: formatAmount(totalDeducted),
      },
      {
        accountCode: vaultCode,
        asset: params.asset,
        direction: 'CREDIT', // Asset decreases with Credit
        amount: params.amount,
      },
    ];

    if (fee > 0n) {
      postings.push({
        accountCode: '4101', // Revenue account
        asset: params.asset,
        direction: 'CREDIT', // Revenue increases with Credit
        amount: formatAmount(fee),
      });
    }

    return this.recordJournal({
      referenceId: `wd_${params.withdrawalId}`,
      eventType: 'WITHDRAWAL',
      description: `Withdrawal settlement for user ${params.userId} of ${params.amount} ${params.asset}`,
      postings,
    });
  }

  private balanceKey(code: string, asset: SupportedAsset, userId?: string): string {
    return JSON.stringify([code, asset, userId ?? null]);
  }

  public getAvailableUnits(userId: string, asset: SupportedAsset): bigint {
    return this.balances.get(this.balanceKey('2101', asset, userId)) ?? 0n;
  }

  public getLockedUnits(userId: string, asset: SupportedAsset): bigint {
    return this.balances.get(this.balanceKey('2102', asset, userId)) ?? 0n;
  }

  public getUserBalance(userId: string, asset: SupportedAsset): number {
    return displayAmount(this.getAvailableUnits(userId, asset));
  }

  public getTotalClientLiabilityUnits(asset: SupportedAsset): bigint {
    let total = 0n;
    for (const [key, balance] of this.balances) {
      const [code, currency] = JSON.parse(key) as [string, string];
      if ((code === '2101' || code === '2102') && currency === asset) total += balance;
    }
    return total;
  }

  public getTotalClientLiabilities(asset: SupportedAsset): number {
    return displayAmount(this.getTotalClientLiabilityUnits(asset));
  }

  public getVaultAssetUnits(asset: SupportedAsset): bigint {
    let total = 0n;
    for (const [key, balance] of this.balances) {
      const [code, currency] = JSON.parse(key) as [string, string];
      if (currency === asset && DoubleEntryLedgerService.COA[code].category === 'ASSET') total += balance;
    }
    return total;
  }

  public getJournalCount(): number {
    return this.journals.size;
  }

  public getPostingsCount(): number {
    return this.postings.length;
  }
}
