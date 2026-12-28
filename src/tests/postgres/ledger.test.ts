import { afterAll, beforeAll, expect, it } from 'vitest';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import type { Pool } from 'pg';
import { connectTestnetDatabase, writerTransaction } from '../../persistence/testnetDatabase.js';
import { PostgresTestnetLedger } from '../../persistence/PostgresTestnetLedger.js';
import { addressFromPublicKey, signingPayload, verifyAndEncodeTransfer } from '../../onxc/transaction.js';
import type { TestnetApproval } from '../../security/testnetApprovals.js';
const key=generateKeyPairSync('ml-dsa-65');
const rawKey=key.publicKey.export({format:'der',type:'spki'}).subarray(-1952);
const signer=addressFromPublicKey(rawKey);
let pool:Pool, ledger:PostgresTestnetLedger;
const hash=()=>randomBytes(32).toString('hex');
const genesis=hash();
const config={connectionString:process.env.WALLET_TEST_DATABASE_URL??'',ssl:false};
beforeAll(async()=>{
  if(!config.connectionString)throw new Error('Provision a disposable test DB first');
  pool=await connectTestnetDatabase(config);
  ledger=new PostgresTestnetLedger(pool,signer);
  await ledger.bindNetwork(genesis,'kms://test');
});
afterAll(async()=>{await pool?.end();});
async function deposit(amountNano:string){
  const owner='u_'+randomUUID();
  const pub=generateKeyPairSync('ml-dsa-65').publicKey.export({format:'der',type:'spki'}).subarray(-1952);
  const recipient=await ledger.registerDepositAddress(owner,'kms://test-deposit',pub);
  const evidence={txHash:hash(),blockHash:hash(),blockHeight:'40',confirmations:10,sender:hash(),recipient,amountNano};
  const journal=await ledger.creditVerifiedDeposit(evidence);
  return {owner,evidence,journal};
}
function approval(ownerId:string,nonce:string,amountNano:string):TestnetApproval{
  return {id:randomUUID(),ownerId,genesisHash:genesis,from:signer,to:hash(),amountNano,gasPriceNano:'1',nonce,timestampNs:(BigInt(Date.now())*1000000n).toString(),expiresAt:Date.now()+60000,riskSignature:'fixture',treasurySignature:'fixture'};
}
it('pins genesis and custody; credits exactly once and persists across pools',async()=>{
  await expect(ledger.bindNetwork(hash(),'kms://test')).rejects.toThrow(/binding mismatch/);
  const {owner,evidence,journal}=await deposit('9007199254740993');
  expect(await ledger.creditVerifiedDeposit(evidence)).toBe(journal);
  await expect(ledger.creditVerifiedDeposit({...evidence,amountNano:'1'})).rejects.toThrow(/Conflicting/);
  const second=await connectTestnetDatabase(config);
  try{
    expect(await new PostgresTestnetLedger(second,signer).getBalance(owner)).toEqual({availableNano:'9007199254740993',heldNano:'0'});
  }finally{await second.end();}
  await expect(ledger.creditVerifiedDeposit({...evidence,txHash:hash(),recipient:hash()})).rejects.toThrow(/registered/);
  await expect(ledger.creditVerifiedDeposit({...evidence,txHash:hash(),sender:signer})).rejects.toThrow(/Internal/);
});
it('serializes competing reservations and settles exact signed withdrawal once',async()=>{
  const {owner}=await deposit('1000');
  const a=approval(owner,'1','700'),b=approval(owner,'2','700');
  const results=await Promise.allSettled([ledger.prepare(a,hash(),rawKey),ledger.prepare(b,hash(),rawKey)]);
  expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
  const winner=results.find(x=>x.status==='fulfilled');
  if(winner?.status!=='fulfilled')throw Error('Missing hold');
  const w=winner.value;
  expect(await ledger.getBalance(owner)).toEqual({availableNano:'279',heldNano:'721'});
  const signature=sign(null,signingPayload(w.intent),key.privateKey);
  const signed=verifyAndEncodeTransfer(w.intent,signature);
  await ledger.persistSigned(w.id,signed);
  await ledger.markBroadcast(w.id);
  const ev={txHash:signed.hash,blockHash:hash(),blockHeight:'41',confirmations:10,sender:signer,recipient:w.intent.to,amountNano:'700',feeNano:'21'};
  await expect(ledger.settleVerified(w.id,{...ev,amountNano:'701'})).rejects.toThrow();
  const settled=await ledger.settleVerified(w.id,ev);
  expect(await ledger.settleVerified(w.id,ev)).toBe(settled);
  expect(await ledger.getBalance(owner)).toEqual({availableNano:'279',heldNano:'0'});
  expect((await ledger.getWithdrawal(w.id))?.state).toBe('SETTLED');
});
it('rejects unbalanced posting, negative funds and direct mutation at DB layer',async()=>{
  const {journal}=await deposit('1');
  await expect(pool.query("UPDATE wallet_testnet.journals SET kind='HOLD' WHERE id=$1",[journal])).rejects.toThrow();
  await expect(writerTransaction(pool,async c=>{await c.query("INSERT INTO wallet_testnet.journals(reference_id,kind,fingerprint) VALUES($1,'DEPOSIT',$2)",[hash(),hash()]);})).rejects.toThrow(/unbalanced/);
  await expect(writerTransaction(pool,async c=>{
    const j=(await c.query<{id:string}>("INSERT INTO wallet_testnet.journals(reference_id,kind,fingerprint) VALUES($1,'HOLD',$2) RETURNING id",[hash(),hash()])).rows[0].id;
    const owner='u_'+randomUUID();
    await c.query("INSERT INTO wallet_testnet.postings(journal_id,account_code,owner_id,direction,amount_nano) VALUES($1,'AVAILABLE',$2,'DEBIT',1),($1,'HELD',$2,'CREDIT',1)",[j,owner]);
  })).rejects.toThrow(/negative/);
  await expect(pool.query("INSERT INTO wallet_testnet.postings(journal_id,account_code,owner_id,direction,amount_nano) VALUES($1,'RESERVE','','DEBIT',1)",[journal])).rejects.toThrow(/committed/);
});
