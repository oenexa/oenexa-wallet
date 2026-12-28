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
  const db = new URL(config.connectionString);
  if (process.env.WALLET_DISPOSABLE_DB !== 'true' || db.hostname !== '127.0.0.1' ||
      db.pathname !== '/oenexa_wallet_testnet' || db.search || db.hash)
    throw Error('Provision a disposable loopback test DB first');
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

// This exercises the actual built operator CLI with a fresh process for every
// command, not just individual services. Same disposable DB binding as above.
it('runs isolated CLI custody lifecycle and fails closed before exact settlement', async () => {
  const { makeCliFixture } = await import('./cliFixture.js');
  const { approvalBytes } = await import('../../security/testnetApprovals.js');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const fixture = await makeCliFixture();
  try {
    const owner = 'cli_'+randomUUID();
    const depositKey = generateKeyPairSync('ml-dsa-65');
    const depositPub = depositKey.publicKey.export({format:'der',type:'spki'}).subarray(-1952);
    const depositAddress = addressFromPublicKey(depositPub);
    const depositHash = hash(), depositBlock = hash(), withdrawBlock = hash(), depositor = hash();
    const depositAmount = '9007199254740993', amount = '9007199254740000';
    const risk = generateKeyPairSync('ml-dsa-65'), treasury = generateKeyPairSync('ml-dsa-65');
    const a = approval(owner, '733', amount);
    a.gasPriceNano = '3';
    a.expiresAt = Date.now()+120000;
    a.riskSignature = sign(null, approvalBytes(a,'RISK'), risk.privateKey).toString('base64');
    a.treasurySignature = sign(null, approvalBytes(a,'TREASURY'), treasury.privateKey).toString('base64');
    const intent = {from: signer, to: a.to, nonce: a.nonce, amountNano: amount, gasPriceNano: a.gasPriceNano,
      timestampNs:a.timestampNs,publicKey:rawKey};
    let badChain = false, disagreeDeposit = false, disagreeNonce = false, badFee = false, corruptSignature = false;
    let loseResponse = false, signedHash: string | undefined, acceptedRaw: string | undefined;
    let proofCalls = 0, signCalls = 0;
    const sends: string[] = [];
    // Two separately authenticated loopback endpoints; consensus is simulated.
    const rpc = (name: 'a'|'b') => (value: unknown) => {
      const req = value as {jsonrpc:string; id:string; method:string; params:unknown[]};
      expect(req.jsonrpc).toBe('2.0');
      let result: unknown;
      const withdrawalHash = signedHash && '0x'+signedHash;
      switch (req.method) {
        case 'onxc_chainInfo': {
          const id = name==='b' && badChain ? 1 : 2;
          result = {chainId:String(id),chain_id:id}; break;
        }
        case 'onxc_blockByHeight':
          if (req.params[0]===0) result={hash:genesis};
          else if(req.params[0]===51) result={hash:depositBlock};
          else if(req.params[0]===52) result={hash:withdrawBlock};
          else throw Error('Unexpected block');
          break;
        case 'onxc_getTransactionCount':
          expect(req.params).toEqual(['0x'+signer]);
          result={address:signer,nonce:name==='b'&&disagreeNonce?734:733}; break;
        case 'onxc_verifyPayment': {
          const p=req.params[0] as {tx_hash:string;expected_to:string;min_amount_nano:string;min_confirmations:number};
          expect(p.min_confirmations).toBe(10);
          const isDeposit = p.tx_hash==='0x'+depositHash;
          expect(p.tx_hash).toBe(isDeposit?'0x'+depositHash:withdrawalHash);
          expect(p.expected_to).toBe('0x'+(isDeposit?depositAddress:a.to));
          expect(p.min_amount_nano).toBe(isDeposit?'1':amount);
          const finalized = isDeposit ? !(name==='b'&&disagreeDeposit) : Boolean(acceptedRaw);
          result = {verified:finalized,finalized,status:finalized?'VERIFIED':'PENDING',tx_hash:p.tx_hash,
            from:isDeposit?depositor:signer,to:isDeposit?depositAddress:a.to,
            amount_nano_onxc:isDeposit?depositAmount:amount,block_hash:isDeposit?depositBlock:withdrawBlock,
            block_height:isDeposit?51:52,confirmations:12};
          break;
        }
        case 'onxc_sendRawTransaction': {
          expect(name).toBe('a');
          const raw=Buffer.from(String(req.params[0]),'hex');
          const verified=verifyAndEncodeTransfer(intent,raw.subarray(-32-3309,-32));
          expect(raw.equals(verified.raw)).toBe(true);
          expect(verified.hash).toBe(signedHash);
          sends.push(raw.toString('hex'));
          if(acceptedRaw) expect(sends.at(-1)).toBe(acceptedRaw);
          acceptedRaw=sends.at(-1);
          if(loseResponse) {loseResponse=false;return undefined;}
          result={tx_hash:signedHash}; break;
        }
        case 'onxc_getTransactionReceipt':
          expect(req.params).toEqual([withdrawalHash]);
          result={status:'0x1',transactionHash:signedHash,blockHash:withdrawBlock,blockNumber:'0x34',
            from:signer,to:a.to,gasUsed:'0x15',effectiveGasPrice:name==='b'&&badFee?'0x4':'0x3'};
          break;
        default: throw Error('Unexpected RPC method: '+req.method);
      }
      return {jsonrpc:'2.0',id:req.id,result};
    };
    const env: NodeJS.ProcessEnv = {
      ONXC_TESTNET_ENABLED:'true', ONXC_TESTNET_GENESIS_HASH:genesis, ONXC_TESTNET_CONFIRMATIONS:'10',
      ONXC_TESTNET_DATABASE_URL:config.connectionString, ONXC_TESTNET_LOCAL_DB:'true',
      ONXC_TESTNET_SIGNER_KEY_URI:'kms://test', ONXC_TESTNET_SIGNER_PUBLIC_KEY_FILE:fixture.write('reserve.pub',rawKey),
      ONXC_TESTNET_RISK_PUBLIC_KEY_FILE:fixture.write('risk.pub',risk.publicKey.export({format:'pem',type:'spki'})),
      ONXC_TESTNET_TREASURY_PUBLIC_KEY_FILE:fixture.write('treasury.pub',treasury.publicKey.export({format:'pem',type:'spki'})),
      ONXC_TESTNET_MAX_AMOUNT_NANO:depositAmount,ONXC_TESTNET_MAX_FEE_NANO:'1000',
      ...await fixture.listen('rpc-a',rpc('a')),
      ...await fixture.listen('rpc-b',rpc('b')),
      ...await fixture.listen('kms',value=>{
        const req=value as {key_uri:string;payload_base64:string};
        const payload=Buffer.from(req.payload_base64,'base64');
        if(req.key_uri==='kms://fixture-deposit'){
          const prefix=Buffer.from('oenexa.wallet.testnet.key-proof.v1:'+genesis+':'+depositAddress+':');
          expect(payload.subarray(0,prefix.length).equals(prefix)).toBe(true);
          expect(payload.length).toBe(prefix.length+32);
          proofCalls++;
          return {signature_base64:sign(null,payload,depositKey.privateKey).toString('base64')};
        }
        expect(req.key_uri).toBe('kms://test');
        expect(payload.equals(signingPayload(intent))).toBe(true);
        signCalls++;
        return {signature_base64:(corruptSignature?Buffer.alloc(3309):sign(null,payload,key.privateKey)).toString('base64')};
      }),
    };
    const approvalFile=fixture.write('approval.json',JSON.stringify(a));
    const tampered=fixture.write('tampered.json',JSON.stringify({...a,amountNano:'1'}));
    const publicFile=fixture.write('deposit.pub',depositPub);
    // Deliberately do not inherit process.env: no live endpoint/credential can
    // leak into the subprocess. Each execution opens and closes its own DB pool.
    const cli=(args:string[], overrides:NodeJS.ProcessEnv={})=>run(process.execPath,['dist/testnet/cli.js',...args],{env:{...env,...overrides},timeout:20000});
    const ok=async(args:string[],overrides?:NodeJS.ProcessEnv)=>JSON.parse((await cli(args,overrides)).stdout);
    const rejected=async(args:string[],overrides?:NodeJS.ProcessEnv)=>{
      await expect(cli(args,overrides)).rejects.toMatchObject({code:1,stdout:'',stderr:expect.stringContaining('Testnet operation rejected')});
    };
    const balance=()=>ok(['balance',owner]);

    await rejected(['check-network'],{ONXC_TESTNET_ENABLED:'false'});
    badChain=true; await rejected(['check-network']); badChain=false;
    expect(await ok(['check-network'])).toEqual({chainId:2,genesis,networkVerified:true});
    expect(await ok(['register',owner,'kms://fixture-deposit',publicFile])).toEqual({address:depositAddress});
    expect(proofCalls).toBe(1);
    disagreeDeposit=true;
    await rejected(['verify-deposit',depositHash,depositAddress]);
    expect(await balance()).toEqual({availableNano:'0',heldNano:'0'});
    disagreeDeposit=false;
    const credited=await ok(['verify-deposit',depositHash,depositAddress]);
    expect(await ok(['verify-deposit',depositHash,depositAddress])).toEqual(credited);
    expect(await balance()).toEqual({availableNano:depositAmount,heldNano:'0'});

    await rejected(['prepare',tampered]);
    expect(await ledger.getWithdrawal(a.id)).toBeUndefined();
    disagreeNonce=true; await rejected(['prepare',approvalFile]); disagreeNonce=false;
    expect(await ledger.getWithdrawal(a.id)).toBeUndefined();
    expect(await balance()).toEqual({availableNano:depositAmount,heldNano:'0'});
    const prepared=await ok(['prepare',approvalFile]);
    expect(prepared).toMatchObject({id:a.id,state:'PREPARED',hash:null,amountNano:amount,feeCapNano:'63'});
    expect(await ok(['prepare',approvalFile])).toEqual(prepared);
    const held={availableNano:'930',heldNano:'9007199254740063'};
    expect(await balance()).toEqual(held);
    await rejected(['broadcast',a.id],{ONXC_TESTNET_BROADCAST_ENABLED:'true'});
    corruptSignature=true; await rejected(['sign',approvalFile]); corruptSignature=false;
    expect((await ledger.getWithdrawal(a.id))?.state).toBe('PREPARED');
    const signed=await ok(['sign',approvalFile]);
    signedHash=signed.hash;
    expect(signed).toMatchObject({state:'SIGNED',hash:expect.stringMatching(/^[a-f0-9]{64}$/)});
    expect(await ok(['sign',approvalFile])).toEqual(signed);
    expect(signCalls).toBe(2); // one rejected and one successful, no re-sign on replay
    const saved=await ledger.getWithdrawal(a.id);
    expect(saved?.raw).toBeInstanceOf(Buffer);
    await rejected(['broadcast',a.id]);
    expect(sends).toHaveLength(0);
    await rejected(['settle',a.id]); // not yet included
    loseResponse=true;
    await rejected(['broadcast',a.id],{ONXC_TESTNET_BROADCAST_ENABLED:'true'});
    expect((await ledger.getWithdrawal(a.id))?.state).toBe('SIGNED');
    expect(await balance()).toEqual(held);
    expect(await ok(['broadcast',a.id],{ONXC_TESTNET_BROADCAST_ENABLED:'true'})).toEqual({hash:signedHash});
    expect(sends).toEqual([saved!.raw!.toString('hex'),saved!.raw!.toString('hex')]);
    expect((await ledger.getWithdrawal(a.id))?.state).toBe('BROADCAST');

    badFee=true;
    await rejected(['settle',a.id]);
    expect(await balance()).toEqual(held);
    badFee=false;
    const settled=await ok(['settle',a.id]);
    expect(await ok(['settle',a.id])).toEqual(settled);
    expect((await ledger.getWithdrawal(a.id))?.state).toBe('SETTLED');
    expect(await balance()).toEqual({availableNano:'930',heldNano:'0'});
    expect(await ok(['broadcast',a.id],{ONXC_TESTNET_BROADCAST_ENABLED:'true'})).toEqual({hash:signedHash});
    expect(sends).toHaveLength(2);
    // Journal and outbox stay one-to-one and immutable across process restarts.
    const records=await pool.query(
      'SELECT j.kind, e.event_type FROM wallet_testnet.journals j JOIN wallet_testnet.outbox_events e ON j.id=e.journal_id WHERE j.reference_id=ANY($1) ORDER BY j.kind',
      [['deposit:'+depositHash,'hold:'+a.id,'settle:'+a.id]]);
    expect(records.rows).toEqual(['DEPOSIT','HOLD','SETTLE'].map(kind=>({kind,event_type:'com.oenexa.wallet.testnet.'+kind.toLowerCase()+'.v1'})));
    expect(fixture.failures).toEqual([]);
  } finally { await fixture.close(); }
}, 120000);
