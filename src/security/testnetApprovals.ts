import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { checkedOwner, normalize32, uint64, TRANSFER_GAS, MAX_UINT64 } from '../onxc/units.js';
import { object } from '../transport/hybridJsonClient.js';

export interface TestnetApproval {
  id:string; ownerId:string; genesisHash:string; from:string; to:string;
  amountNano:string; gasPriceNano:string; nonce:string; timestampNs:string;
  expiresAt:number; riskSignature:string; treasurySignature:string;
}
const MAX_APPROVAL_WINDOW_MS=15*60_000;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseApproval(value:unknown):TestnetApproval {
  const x=object(value);
  if(typeof x.id!=='string'||!UUID.test(x.id)||typeof x.expiresAt!=='number'||!Number.isSafeInteger(x.expiresAt)||
     typeof x.riskSignature!=='string'||typeof x.treasurySignature!=='string')throw new Error('Invalid approval envelope');
  return {
    id:x.id.toLowerCase(),ownerId:checkedOwner(x.ownerId),genesisHash:normalize32(x.genesisHash),
    from:normalize32(x.from),to:normalize32(x.to),amountNano:uint64(x.amountNano,true).toString(),
    gasPriceNano:uint64(x.gasPriceNano,true).toString(),nonce:uint64(x.nonce).toString(),
    timestampNs:uint64(x.timestampNs,true).toString(),expiresAt:x.expiresAt,
    riskSignature:x.riskSignature,treasurySignature:x.treasurySignature,
  };
}
export function approvalBytes(intent:TestnetApproval,role:'RISK'|'TREASURY'):Buffer {
  return Buffer.from(JSON.stringify(['oenexa.wallet.testnet.withdrawal.v1',role,'2',intent.id,intent.ownerId,intent.genesisHash,intent.from,intent.to,
    intent.amountNano,intent.gasPriceNano,intent.nonce,intent.timestampNs,intent.expiresAt]));
}
function publicKey(pem:string):KeyObject {
  if(!pem.startsWith('-----BEGIN PUBLIC KEY-----'))throw new Error('Public SPKI PEM required');
  const key=createPublicKey(pem);
  if(String(key.asymmetricKeyType)!=='ml-dsa-65')throw new Error('ML-DSA-65 approval key required');
  return key;
}
function sig(s:string):Buffer {
  if(s.length!==4412||!(/^[A-Za-z0-9+/]+$/).test(s))throw new Error('Invalid approval signature encoding');
  const bytes=Buffer.from(s,'base64');
  if(bytes.length!==3309||bytes.toString('base64')!==s)throw new Error('Invalid approval signature');
  return bytes;
}
export class TestnetApprovals {
  private readonly risk:KeyObject;
  private readonly treasury:KeyObject;
  constructor(riskPem:string,treasuryPem:string,private readonly genesis:string,private readonly maxAmount:bigint,private readonly maxFee:bigint){
    this.risk=publicKey(riskPem);this.treasury=publicKey(treasuryPem);
    if(this.risk.export({type:'spki',format:'der'}).equals(this.treasury.export({type:'spki',format:'der'})))throw new Error('Independent approval keys required');
    if(maxAmount<=0n||maxFee<=0n||maxAmount+maxFee>MAX_UINT64)throw new Error('Invalid approval limits');
  }
  verify(raw:unknown,now=Date.now()):{intent:TestnetApproval;digest:string}{
    const intent=parseApproval(raw);
    const fee=uint64(intent.gasPriceNano,true)*TRANSFER_GAS;
    const timestamp=uint64(intent.timestampNs,true)/1_000_000n;
    if(intent.genesisHash!==normalize32(this.genesis)||intent.from===intent.to||intent.expiresAt<=now||intent.expiresAt-now>MAX_APPROVAL_WINDOW_MS||
       timestamp>BigInt(now+30000)||timestamp<BigInt(now-MAX_APPROVAL_WINDOW_MS)||uint64(intent.amountNano,true)>this.maxAmount||fee>this.maxFee)throw new Error('Approval outside testnet policy');
    if(!verify(null,approvalBytes(intent,'RISK'),this.risk,sig(intent.riskSignature))||
       !verify(null,approvalBytes(intent,'TREASURY'),this.treasury,sig(intent.treasurySignature)))throw new Error('Two valid independent approvals required');
    return {intent,digest:createHash('sha256').update(approvalBytes(intent,'RISK')).update(sig(intent.riskSignature)).update(sig(intent.treasurySignature)).digest('hex')};
  }
}
