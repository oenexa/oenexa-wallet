import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { createCloudEvent, EventTypes, type CloudEvent, type WalletDepositDetectedPayload } from '../domain/events.js';
import { parseAmount, formatAmount, assertSupportedAsset } from '../domain/amount.js';
import type { WalletAccount, AssetBalance, LedgerEntry, ShieldedNote, SupportedAsset } from '../domain/types.js';
import { DoubleEntryLedgerService } from './DoubleEntryLedgerService.js';

/** In-memory compatibility facade. Uses the shared ledger; never broadcasts or receives real money. */
export class WalletService {
  private accounts = new Map<string, WalletAccount>();
  private owners = new Map<string, string>();
  private outbox: CloudEvent<any>[] = [];
  private depositResults = new Map<string, { entry: LedgerEntry; event: CloudEvent<any> }>();

  constructor(private readonly ledger = new DoubleEntryLedgerService()) {}

  public createAccount(userId: string): { account: WalletAccount; event: CloudEvent<any> } {
    if (!userId?.trim() || this.owners.has(userId)) throw new Error('Invalid user or account already exists');
    const account: WalletAccount = {
      id: 'wlt_' + randomUUID(), userId, address: 'demo_' + randomUUID(), createdAt: new Date().toISOString(),
    };
    this.accounts.set(account.id, account);
    this.owners.set(userId, account.id);
    const event = createCloudEvent({
      type: EventTypes.WALLET_ACCOUNT_CREATED, source: 'https://api.oenexa.com/v1/wallet',
      data: { accountId: account.id, userId, address: account.address, simulated: true }, subject: userId,
    });
    this.outbox.push(event);
    return structuredClone({ account, event });
  }

  private owner(accountId: string): string {
    const account = this.accounts.get(accountId);
    if (!account) throw new Error('Wallet account not found');
    return account.userId;
  }

  public recordDeposit(params: {
    accountId: string; asset: SupportedAsset; amount: string; txHash: string; confirmations: number;
  }): { entry: LedgerEntry; event: CloudEvent<any> } {
    const userId = this.owner(params.accountId);
    assertSupportedAsset(params.asset);
    try { parseAmount(params.amount); } catch { throw new Error('Deposit amount must be greater than zero.'); }
    if (!params.txHash?.trim() || !Number.isSafeInteger(params.confirmations) || params.confirmations < 1) throw new Error('Invalid deposit observation');
    const journal = this.ledger.processDeposit({ ...params, userId });
    const previous = this.depositResults.get(journal.journalId);
    if (previous) return structuredClone(previous);
    const entry: LedgerEntry = {
      id: journal.postings[1].postingId, accountId: params.accountId, asset: params.asset,
      type: 'CREDIT', amount: params.amount, referenceId: params.txHash, timestamp: journal.timestamp,
    };
    const payload: WalletDepositDetectedPayload = {
      accountId: params.accountId, asset: params.asset, amount: params.amount,
      txHash: params.txHash, confirmations: params.confirmations,
    };
    const event = createCloudEvent({
      type: EventTypes.WALLET_DEPOSIT_DETECTED, source: 'https://api.oenexa.com/v1/wallet',
      data: { ...payload, simulated: true }, subject: params.accountId,
    });
    this.outbox.push(event);
    this.depositResults.set(journal.journalId, { entry, event });
    return structuredClone({ entry, event });
  }

  public getBalance(accountId: string, asset: SupportedAsset): AssetBalance {
    const userId = this.owner(accountId);
    assertSupportedAsset(asset);
    const available = this.ledger.getAvailableUnits(userId, asset);
    const locked = this.ledger.getLockedUnits(userId, asset);
    return { asset, available: formatAmount(available), locked: formatAmount(locked), total: formatAmount(available + locked) };
  }

  public withdraw(params: {
    accountId: string; asset: SupportedAsset; amount: string; destinationAddress: string;
  }): { entry: LedgerEntry; event: CloudEvent<any> } {
    const userId = this.owner(params.accountId);
    assertSupportedAsset(params.asset);
    try { parseAmount(params.amount); } catch { throw new Error('Withdrawal amount must be greater than zero.'); }
    if (!params.destinationAddress?.trim()) throw new Error('Destination required');
    const referenceId = 'wd_' + randomUUID();
    const journal = this.ledger.processWithdrawal({ ...params, userId, withdrawalId: referenceId });
    const entry: LedgerEntry = {
      id: journal.postings[0].postingId, accountId: params.accountId, asset: params.asset,
      type: 'DEBIT', amount: params.amount, referenceId, timestamp: journal.timestamp,
    };
    const event = createCloudEvent({
      type: EventTypes.WALLET_WITHDRAWAL_SETTLED, source: 'https://api.oenexa.com/v1/wallet',
      data: { ...params, ledgerId: entry.id, simulated: true }, subject: params.accountId,
    });
    this.outbox.push(event);
    return structuredClone({ entry, event });
  }

  /** Hash commitment demo ONLY; no funded note, ZK proof, or spend mechanism. */
  public createShieldedNote(params: { accountId: string; asset: SupportedAsset; amount: string }): ShieldedNote {
    this.owner(params.accountId);
    assertSupportedAsset(params.asset);
    const amount = formatAmount(parseAmount(params.amount));
    const nullifier = randomBytes(32);
    const trapdoor = randomBytes(32);
    return {
      commitment: createHash('sha256').update('oenexa.demo.note.v1').update(JSON.stringify([params.accountId, params.asset, amount])).update(nullifier).update(trapdoor).digest('hex'),
      nullifierHash: createHash('sha256').update(nullifier).digest('hex'),
      asset: params.asset, amount, timestamp: new Date().toISOString(), spent: false, simulated: true,
    };
  }

  public getOutbox(): CloudEvent<any>[] { return structuredClone(this.outbox); }
}
