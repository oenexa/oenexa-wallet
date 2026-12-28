import type { Pool, PoolClient } from 'pg';
import { writerTransaction } from './testnetDatabase.js';
import { appendJournal, balanceUnits, type Posting } from './testnetJournal.js';
import { addressFromPublicKey, verifyAndEncodeTransfer, type SignedTransfer, type TransferIntent } from '../onxc/transaction.js';
import { checkedOwner, normalize32, uint64, TRANSFER_GAS, MAX_UINT64 } from '../onxc/units.js';
import type { PaymentEvidence, SettlementEvidence } from '../onxc/verifiedRpc.js';
import type { TestnetApproval } from '../security/testnetApprovals.js';

type WithdrawalState='PREPARED'|'SIGNED'|'BROADCAST'|'SETTLED';
interface WithdrawalRow {
  id:string;owner_id:string;signer_address:string;destination:string;amount_nano:string;fee_cap_nano:string;
  approval_digest:string;nonce:string;signer_public_key:Buffer;gas_price_nano:string;timestamp_ns:string;
  approval_expires_at:Date;raw_transaction:Buffer|null;tx_hash:string|null;state:WithdrawalState;
  hold_journal_id:string;settlement_journal_id:string|null;actual_fee_nano:string|null;
}
export interface PreparedWithdrawal {
  id:string;ownerId:string;intent:TransferIntent;feeCapNano:string;digest:string;
  expiresAt:number;state:WithdrawalState;raw:Buffer|null;hash:string|null;
}
function materialize(row:WithdrawalRow):PreparedWithdrawal {
  return {id:row.id,ownerId:row.owner_id,feeCapNano:row.fee_cap_nano,digest:row.approval_digest,expiresAt:row.approval_expires_at.getTime(),
    state:row.state,raw:row.raw_transaction,hash:row.tx_hash,intent:{from:row.signer_address,to:row.destination,nonce:row.nonce,
      amountNano:row.amount_nano,gasPriceNano:row.gas_price_nano,timestampNs:row.timestamp_ns,publicKey:row.signer_public_key}};
}
function evidenceValues(p:PaymentEvidence):unknown[]{
  if(!Number.isSafeInteger(p.confirmations)||p.confirmations<2||p.confirmations>2147483647)throw new Error('Invalid evidence confirmations');
  return [normalize32(p.txHash), normalize32(p.blockHash),uint64(p.blockHeight).toString(),p.confirmations,
    normalize32(p.sender),normalize32(p.recipient),uint64(p.amountNano,true).toString()];
}
async function storeEvidence(c:PoolClient,p:PaymentEvidence,journalId:string,kind:'DEPOSIT'|'SETTLE'){
  await c.query('INSERT INTO wallet_testnet.chain_evidence(tx_hash,block_hash,block_height,confirmations,sender,recipient,amount_nano,journal_id,kind) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [...evidenceValues(p),journalId,kind]);
}
export class PostgresTestnetLedger {
  constructor(private readonly pool:Pool,private readonly signerAddress:string){normalize32(signerAddress)}
  async bindNetwork(genesisHash:string,keyUri:string):Promise<void>{
    const genesis=normalize32(genesisHash), signer=normalize32(this.signerAddress);
    if(!keyUri||keyUri.length>512)throw new Error('Invalid custody binding');
    await writerTransaction(this.pool,async c=>{
      await c.query('INSERT INTO wallet_testnet.network_binding(genesis_hash,signer_address,signer_key_uri) VALUES($1,$2,$3) ON CONFLICT(singleton) DO NOTHING',[genesis,signer,keyUri]);
      const row=(await c.query<{genesis_hash:string;signer_address:string;signer_key_uri:string}>('SELECT genesis_hash,signer_address,signer_key_uri FROM wallet_testnet.network_binding')).rows[0];
      if(!row||row.genesis_hash!==genesis||row.signer_address!==signer||row.signer_key_uri!==keyUri)throw new Error('Database network/custody binding mismatch');
    });
  }
  async registerDepositAddress(ownerId:string,keyUri:string,key:Buffer):Promise<string>{
    const owner=checkedOwner(ownerId),address=addressFromPublicKey(key);
    if(!keyUri||keyUri.length>512||address===normalize32(this.signerAddress))throw new Error('Invalid deposit key assignment');
    return writerTransaction(this.pool,async c=>{
      const prior=await c.query<{owner_id:string;key_uri:string;public_key:Buffer}>('SELECT owner_id,key_uri,public_key FROM wallet_testnet.deposit_addresses WHERE address=$1',[address]);
      if(prior.rowCount){
        if(prior.rows[0].owner_id!==owner||prior.rows[0].key_uri!==keyUri||!prior.rows[0].public_key.equals(key))throw new Error('Conflicting deposit address assignment');
      }else await c.query('INSERT INTO wallet_testnet.deposit_addresses(owner_id,address,key_uri,public_key) VALUES($1,$2,$3,$4)',[owner,address,keyUri,key]);
      return address;
    });
  }
  async getBalance(ownerId:string):Promise<{availableNano:string;heldNano:string}>{
    const owner=checkedOwner(ownerId);
    return writerTransaction(this.pool,async c=>({availableNano:(await balanceUnits(c,owner,'AVAILABLE')).toString(),heldNano:(await balanceUnits(c,owner,'HELD')).toString()}));
  }
  /** Called only by the authenticated chain workflow, never by a customer-controlled API. */
  async creditVerifiedDeposit(p:PaymentEvidence):Promise<string>{
    evidenceValues(p);
    return writerTransaction(this.pool,async c=>{
      // Internal custody movements are not customer deposits.
      const owner=await c.query<{owner_id:string}>('SELECT owner_id FROM wallet_testnet.deposit_addresses WHERE address=$1',[normalize32(p.recipient)]);
      if(!owner.rowCount)throw new Error('Deposit address not registered');
      const internal=await c.query('SELECT id FROM wallet_testnet.deposit_addresses WHERE address=$1',[normalize32(p.sender)]);
      if(internal.rowCount||normalize32(p.sender)===normalize32(this.signerAddress))throw new Error('Internal custody transfer cannot be credited');
      const prior=await c.query<{journal_id:string;kind:string;recipient:string;sender:string;amount_nano:string;block_hash:string;block_height:string}>(
        'SELECT journal_id,kind,recipient,sender,amount_nano,block_hash,block_height FROM wallet_testnet.chain_evidence WHERE tx_hash=$1',[normalize32(p.txHash)]);
      if(prior.rowCount){
        const e=prior.rows[0];
        if(e.kind!=='DEPOSIT'||e.recipient!==normalize32(p.recipient)||e.sender!==normalize32(p.sender)||e.amount_nano!==p.amountNano||e.block_hash!==normalize32(p.blockHash)||e.block_height!==p.blockHeight)throw new Error('Conflicting confirmed deposit; reconcile manually');
        return e.journal_id;
      }
      const amount=uint64(p.amountNano,true),user=owner.rows[0].owner_id;
      const journalId=await appendJournal(c,'deposit:'+normalize32(p.txHash),'DEPOSIT',[
        {account:'RESERVE',owner:'',direction:'DEBIT',amount},{account:'AVAILABLE',owner:user,direction:'CREDIT',amount},
      ],{ownerId:user,amountNano:p.amountNano,txHash:normalize32(p.txHash),blockHash:normalize32(p.blockHash)});
      await storeEvidence(c,p,journalId,'DEPOSIT');return journalId;
    });
  }
  async getWithdrawal(id:string):Promise<PreparedWithdrawal|undefined>{
    const r=await this.pool.query<WithdrawalRow>('SELECT * FROM wallet_testnet.withdrawals WHERE id=$1',[id]);
    return r.rowCount?materialize(r.rows[0]):undefined;
  }
  async prepare(approval:TestnetApproval,digest:string,publicKey:Buffer):Promise<PreparedWithdrawal>{
    const owner=checkedOwner(approval.ownerId),amount=uint64(approval.amountNano,true),fee=uint64(approval.gasPriceNano,true)*TRANSFER_GAS;
    if(approval.from!==normalize32(this.signerAddress)||addressFromPublicKey(publicKey)!==approval.from||fee+amount>MAX_UINT64||approval.expiresAt<=Date.now())throw new Error('Invalid prepared withdrawal');
    return writerTransaction(this.pool,async c=>{
      const existing=await c.query<WithdrawalRow>('SELECT * FROM wallet_testnet.withdrawals WHERE id=$1',[approval.id]);
      if(existing.rowCount){
        const row=existing.rows[0];
        if(row.approval_digest!==digest)throw new Error('Withdrawal idempotency conflict');
        return materialize(row);
      }
      const internal=await c.query('SELECT id FROM wallet_testnet.deposit_addresses WHERE address=$1',[approval.to]);
      if(internal.rowCount||approval.to===approval.from)throw new Error('Internal transfer not supported');
      const hold=amount+fee;
      const holdJournal=await appendJournal(c,'hold:'+approval.id,'HOLD',[
        {account:'AVAILABLE',owner,direction:'DEBIT',amount:hold},{account:'HELD',owner,direction:'CREDIT',amount:hold},
      ],{operationId:approval.id,ownerId:owner,amountNano:approval.amountNano,feeCapNano:fee.toString(),approvalDigest:digest});
      const result=await c.query<WithdrawalRow>(
        `INSERT INTO wallet_testnet.withdrawals(id,owner_id,signer_address,destination,amount_nano,fee_cap_nano,approval_digest,nonce,signer_public_key,gas_price_nano,timestamp_ns,approval_expires_at,state,hold_journal_id)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'PREPARED',$13) RETURNING *`,
        [approval.id,owner,approval.from,approval.to,amount.toString(),fee.toString(),digest,approval.nonce,publicKey,approval.gasPriceNano,approval.timestampNs,new Date(approval.expiresAt),holdJournal]);
      return materialize(result.rows[0]);
    });
  }
  async persistSigned(id:string,signed:SignedTransfer):Promise<PreparedWithdrawal>{
    return writerTransaction(this.pool,async c=>{
      const row=(await c.query<WithdrawalRow>('SELECT * FROM wallet_testnet.withdrawals WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if(!row)throw new Error('Unknown withdrawal');
      const existing=materialize(row);
      if(existing.state!=='PREPARED'){
        // Concurrent nondeterministic valid signature never displaces the stored bytes.
        return existing;
      }
      if(existing.expiresAt<=Date.now())throw new Error('Approval expired; keep hold for reconciliation');
      const verified=verifyAndEncodeTransfer(existing.intent,signed.signature);
      if(verified.hash!==signed.hash||!verified.raw.equals(signed.raw))throw new Error('Invalid signed transaction');
      const result=await c.query<WithdrawalRow>("UPDATE wallet_testnet.withdrawals SET state='SIGNED',raw_transaction=$2,tx_hash=$3,updated_at=now() WHERE id=$1 RETURNING *",[id,verified.raw,verified.hash]);
      return materialize(result.rows[0]);
    });
  }
  async markBroadcast(id:string):Promise<void>{
    await writerTransaction(this.pool,async c=>{
      const row=(await c.query<WithdrawalRow>('SELECT * FROM wallet_testnet.withdrawals WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if(!row||row.state==='PREPARED')throw new Error('Withdrawal has no signed transaction');
      if(row.state==='SIGNED')await c.query("UPDATE wallet_testnet.withdrawals SET state='BROADCAST',updated_at=now() WHERE id=$1",[id]);
    });
  }
  async settleVerified(id:string,p:SettlementEvidence):Promise<string>{
    evidenceValues(p);
    return writerTransaction(this.pool,async c=>{
      const row=(await c.query<WithdrawalRow>('SELECT * FROM wallet_testnet.withdrawals WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if(!row||row.state==='PREPARED'||row.tx_hash!==p.txHash||row.signer_address!==p.sender||row.destination!==p.recipient||row.amount_nano!==p.amountNano)throw new Error('Evidence does not match withdrawal');
      const amount=uint64(p.amountNano,true),fee=uint64(p.feeNano,true),cap=uint64(row.fee_cap_nano,true);
      if(fee>cap)throw new Error('Actual fee exceeds reserve');
      if(row.state==='SETTLED'){
        const old=await c.query<{block_hash:string;block_height:string}>('SELECT block_hash,block_height FROM wallet_testnet.chain_evidence WHERE tx_hash=$1',[p.txHash]);
        if(row.actual_fee_nano!==p.feeNano||old.rows[0]?.block_hash!==p.blockHash||old.rows[0]?.block_height!==p.blockHeight)throw new Error('Conflicting settlement; reconcile manually');
        return row.settlement_journal_id!;
      }
      const postings:Posting[]=[
        {account:'HELD',owner:row.owner_id,direction:'DEBIT',amount:amount+cap},
        {account:'RESERVE',owner:'',direction:'CREDIT',amount:amount+fee},
      ];
      if(cap>fee)postings.push({account:'AVAILABLE',owner:row.owner_id,direction:'CREDIT',amount:cap-fee});
      const journal=await appendJournal(c,'settle:'+id,'SETTLE',postings,{operationId:id,amountNano:p.amountNano,feeNano:p.feeNano,txHash:p.txHash,blockHash:p.blockHash});
      await storeEvidence(c,p,journal,'SETTLE');
      await c.query("UPDATE wallet_testnet.withdrawals SET state='SETTLED',actual_fee_nano=$2,settlement_journal_id=$3,updated_at=now() WHERE id=$1",[id,p.feeNano,journal]);
      return journal;
    });
  }
}
