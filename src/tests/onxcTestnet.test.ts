import { generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { addressFromPublicKey, publicKeyObject, signingPayload, verifyAndEncodeTransfer } from '../onxc/transaction.js';
import { RemoteOnxcSigner } from '../custody/remoteSigner.js';
import { OnxcNodeQuorum, OnxcRpc } from '../onxc/verifiedRpc.js';
import { approvalBytes, TestnetApprovals, type TestnetApproval } from '../security/testnetApprovals.js';
import { uint64 } from '../onxc/units.js';
import type { JsonTransport } from '../transport/hybridJsonClient.js';
const key=generateKeyPairSync('ml-dsa-65');
const rawKey=key.publicKey.export({format:'der',type:'spki'}).subarray(-1952);
const from=addressFromPublicKey(rawKey),to='ab'.repeat(32),genesis='34'.repeat(32),hash='56'.repeat(32),block='78'.repeat(32);
const intent={from,to,publicKey:rawKey,nonce:'7',amountNano:'9007199254740993',gasPriceNano:'3',timestampNs:'1798490000000000000'};
describe('native ONXC testnet cryptography',()=>{
  it('uses exact u64 fields and rejects tampering rather than simulating signatures',()=>{
    const payload=signingPayload(intent);
    expect(payload.readBigUInt64BE(2)).toBe(2n);
    expect(payload.readBigUInt64BE(10)).toBe(7n);
    expect(payload.readBigUInt64BE(82)).toBe(9007199254740993n);
    expect(payload.readBigUInt64BE(90)).toBe(21n);
    expect(payload.length).toBe(2070);
    const signature=sign(null,payload,key.privateKey);
    const signed=verifyAndEncodeTransfer(intent,signature);
    expect(signed.raw.subarray(0,7).toString()).toBe('ONXTX01');
    expect(signed.raw.subarray(-32).toString('hex')).toBe(signed.hash);
    expect(verify(null,payload,publicKeyObject(rawKey),signature)).toBe(true);
    expect(()=>verifyAndEncodeTransfer({...intent,amountNano:'1'},signature)).toThrow(/signature/);
    expect(()=>uint64(9007199254740993)).toThrow();
    expect(()=>uint64('18446744073709551616')).toThrow();
  });
  it('validates actual remote signature and proof of key possession',async()=>{
    const transport:JsonTransport={async post(body){const x=body as {key_uri:string;payload_base64:string};
      expect(x.key_uri).toBe('kms://test');
      return {signature_base64:sign(null,Buffer.from(x.payload_base64,'base64'),key.privateKey).toString('base64')};
    }};
    const remote=new RemoteOnxcSigner(transport,'kms://test',rawKey);
    await remote.proveControl(genesis);
    expect((await remote.signTransfer(intent)).signature.length).toBe(3309);
    const bad=new RemoteOnxcSigner({post:async()=>({signature_base64:Buffer.alloc(3309).toString('base64')})},'kms://test',rawKey);
    await expect(bad.signTransfer(intent)).rejects.toThrow();
  });
  it('requires two distinct role signatures with an expiring testnet-specific exact intent',()=>{
    const risk=generateKeyPairSync('ml-dsa-65'),treasury=generateKeyPairSync('ml-dsa-65');
    const riskPem=risk.publicKey.export({format:'pem',type:'spki'}).toString(),treasPem=treasury.publicKey.export({format:'pem',type:'spki'}).toString();
    const verifier=new TestnetApprovals(riskPem,treasPem,genesis,1000n,1000n);
    const now=Date.now();
    const a:TestnetApproval={id:randomUUID(),ownerId:'test-user',genesisHash:genesis,from,to,amountNano:'100',gasPriceNano:'3',nonce:'7',timestampNs:(BigInt(now)*1000000n).toString(),expiresAt:now+60000,riskSignature:'',treasurySignature:''};
    a.riskSignature=sign(null,approvalBytes(a,'RISK'),risk.privateKey).toString('base64');
    a.treasurySignature=sign(null,approvalBytes(a,'TREASURY'),treasury.privateKey).toString('base64');
    expect(verifier.verify(a,now).digest).toMatch(/^[a-f0-9]{64}$/);
    expect(()=>verifier.verify({...a,amountNano:'101'},now)).toThrow();
    expect(()=>verifier.verify(a,a.expiresAt)).toThrow();
    expect(()=>new TestnetApprovals(riskPem,riskPem,genesis,1000n,1000n)).toThrow();
  });
});
function rpc(name:string,change:Record<string,unknown>={},chainId='2'){
  return new OnxcRpc(name,{async post(value){
    const req=value as {id:string;method:string;params:unknown[]};
    let result:unknown;
    switch(req.method){
      case 'onxc_chainInfo':result={chainId,chain_id:Number(chainId)};break;
      case 'onxc_blockByHeight':result={hash:req.params[0]===0?genesis:block};break;
      case 'onxc_verifyPayment':result={verified:true,finalized:true,status:'VERIFIED',tx_hash:hash,from,to,amount_nano_onxc:'101',block_hash:block,block_height:10,confirmations:12,...change};break;
      case 'onxc_getTransactionCount':result={address:from,nonce:7};break;
      case 'onxc_getTransactionReceipt':result={status:'0x1',transactionHash:hash,blockHash:block,blockNumber:'0xa',from,to,gasUsed:'0x15',effectiveGasPrice:'0x3'};break;
      default:throw Error('Unexpected fixture method');
    }
    return {jsonrpc:'2.0',id:req.id,result};
  }},genesis);
}
it('accepts only matching finalized canonical payments and exact fee receipts',async()=>{
  const q=new OnxcNodeQuorum(rpc('a'),rpc('b'),10);
  expect(await q.nonce(from)).toBe('7');
  expect((await q.verifyDeposit(hash,to)).amountNano).toBe('101');
  expect((await q.verifySettlement(hash,to,'101',from,'63')).feeNano).toBe('63');
  for(const node of [rpc('b',{finalized:false}),rpc('b',{amount_nano_onxc:'102'}),rpc('b',{block_hash:'12'.repeat(32)}),rpc('b',{},'1')]){
    await expect(new OnxcNodeQuorum(rpc('a'),node,10).verifyDeposit(hash,to)).rejects.toThrow();
  }
  await expect(q.verifySettlement(hash,to,'100',from,'63')).rejects.toThrow();
  await expect(q.verifySettlement(hash,to,'101',from,'62')).rejects.toThrow();
});
