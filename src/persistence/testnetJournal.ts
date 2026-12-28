import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { MAX_UINT64, checkedOwner } from '../onxc/units.js';

export type Account = 'RESERVE' | 'AVAILABLE' | 'HELD';
export interface Posting { account: Account; owner: string; direction: 'DEBIT' | 'CREDIT'; amount: bigint }
export type JournalKind = 'DEPOSIT' | 'HOLD' | 'SETTLE';

export async function balanceUnits(client: Pick<PoolClient,'query'>, owner: string, account: Account): Promise<bigint> {
  const result = await client.query<{ units: string }>(
    `SELECT coalesce(sum(CASE WHEN direction = $3 THEN amount_nano ELSE -amount_nano END),0)::text AS units
     FROM wallet_testnet.postings WHERE owner_id=$1 AND account_code=$2`,
    [owner, account, account === 'RESERVE' ? 'DEBIT' : 'CREDIT'],
  );
  return BigInt(result.rows[0].units);
}

/** Only invoke inside writerTransaction. Atomic journal + immutable outbox, balance derived from postings. */
export async function appendJournal(
  client: PoolClient, reference: string, kind: JournalKind, postings: Posting[], event: Record<string, unknown>,
): Promise<string> {
  if (postings.length < 2) throw new Error('Journal requires balanced postings');
  let sum = 0n;
  const changes = new Map<string,{owner:string;account:Account;delta:bigint}>();
  for (const p of postings) {
    if (!['RESERVE','AVAILABLE','HELD'].includes(p.account) || !['DEBIT','CREDIT'].includes(p.direction) || p.amount <= 0n || p.amount > MAX_UINT64) throw new Error('Invalid posting');
    if (p.account === 'RESERVE') { if (p.owner !== '') throw new Error('Invalid reserve owner'); }
    else checkedOwner(p.owner);
    sum += p.direction === 'DEBIT' ? p.amount : -p.amount;
    const key = JSON.stringify([p.owner,p.account]);
    const d = p.direction === (p.account === 'RESERVE' ? 'DEBIT' : 'CREDIT') ? p.amount : -p.amount;
    changes.set(key,{owner:p.owner,account:p.account,delta:(changes.get(key)?.delta ?? 0n)+d});
  }
  if (sum !== 0n) throw new Error('Unbalanced journal');
  const fingerprint = createHash('sha256').update(JSON.stringify([kind,postings.map(p=>[p.account,p.owner,p.direction,p.amount.toString()]),event])).digest('hex');
  const prior = await client.query<{ id: string; fingerprint: string }>('SELECT id,fingerprint FROM wallet_testnet.journals WHERE reference_id=$1',[reference]);
  if (prior.rowCount) {
    if (prior.rows[0].fingerprint !== fingerprint) throw new Error('Journal idempotency conflict');
    return prior.rows[0].id;
  }
  for(const p of changes.values()) {
    if ((await balanceUnits(client,p.owner,p.account))+p.delta<0n) throw new Error('Insufficient funds or reserves');
  }
  const created = await client.query<{id:string}>('INSERT INTO wallet_testnet.journals(reference_id,kind,fingerprint) VALUES($1,$2,$3) RETURNING id',[reference,kind,fingerprint]);
  const id = created.rows[0].id;
  for(const p of postings) await client.query('INSERT INTO wallet_testnet.postings(journal_id,account_code,owner_id,direction,amount_nano) VALUES($1,$2,$3,$4,$5)',[id,p.account,p.owner,p.direction,p.amount.toString()]);
  await client.query('INSERT INTO wallet_testnet.outbox_events(journal_id,event_type,payload) VALUES($1,$2,$3::jsonb)',[id,'com.oenexa.wallet.testnet.'+kind.toLowerCase()+'.v1',JSON.stringify({ ...event, network:'ONXC_TESTNET', chainId:'2', journalId:id })]);
  return id;
}
