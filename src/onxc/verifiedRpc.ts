import { randomUUID } from 'node:crypto';
import type { JsonTransport } from '../transport/hybridJsonClient.js';
import { object } from '../transport/hybridJsonClient.js';
import { normalize32, uint64, hexUint64, ONXC_TESTNET_CHAIN_ID, TRANSFER_GAS } from './units.js';

export interface PaymentEvidence {
  txHash:string; blockHash:string; blockHeight:string; confirmations:number;
  sender:string; recipient:string; amountNano:string;
}
export interface SettlementEvidence extends PaymentEvidence { feeNano:string }

export class OnxcRpc {
  constructor(public readonly name:string, private readonly transport:JsonTransport, private readonly genesis:string) {
    normalize32(genesis);
  }
  async call(method:string,params:unknown[]):Promise<unknown>{
    const id=randomUUID();
    const response=object(await this.transport.post({jsonrpc:'2.0',id,method,params}));
    if(response.jsonrpc!=='2.0'||response.id!==id||'error' in response||!('result' in response))throw new Error('RPC response failed integrity checks');
    return response.result;
  }
  async assertTestnet():Promise<void>{
    const info=object(await this.call('onxc_chainInfo',[]));
    if(info.chainId!==ONXC_TESTNET_CHAIN_ID.toString()||info.chain_id!==Number(ONXC_TESTNET_CHAIN_ID))throw new Error('Unexpected ONXC chain');
    const genesis=object(await this.call('onxc_blockByHeight',[0]));
    if(normalize32(genesis.hash)!==normalize32(this.genesis))throw new Error('Unexpected ONXC genesis');
  }
  async nonce(address:string):Promise<string>{
    await this.assertTestnet();
    const data=object(await this.call('onxc_getTransactionCount',['0x'+normalize32(address)]));
    if(normalize32(data.address)!==normalize32(address))throw new Error('Nonce address mismatch');
    const n=data.nonce;
    if(typeof n==='number'&&!Number.isSafeInteger(n))throw new Error('Unsafe nonce JSON number');
    return uint64(typeof n==='number'?String(n):n).toString();
  }
  async verifyPayment(txHash:string,recipient:string,minimumNano:string,requiredConfirmations:number):Promise<PaymentEvidence>{
    if(!Number.isSafeInteger(requiredConfirmations)||requiredConfirmations<2||requiredConfirmations>10000)throw new Error('Unsafe confirmation policy');
    await this.assertTestnet();
    const hash=normalize32(txHash),to=normalize32(recipient);
    const p=object(await this.call('onxc_verifyPayment',[{
      tx_hash:'0x'+hash,expected_to:'0x'+to,min_amount_nano:uint64(minimumNano,true).toString(),min_confirmations:requiredConfirmations,
    }]));
    if(p.verified!==true||p.finalized!==true||p.status!=='VERIFIED'||normalize32(p.tx_hash)!==hash||normalize32(p.to)!==to)throw new Error('Payment not verified');
    if(typeof p.confirmations!=='number'||!Number.isSafeInteger(p.confirmations)||p.confirmations<requiredConfirmations||p.confirmations>2147483647||
       typeof p.block_height!=='number'||!Number.isSafeInteger(p.block_height)||p.block_height<0)throw new Error('Invalid finality metadata');
    const amount=uint64(p.amount_nano_onxc,true);
    if(amount<uint64(minimumNano,true))throw new Error('Underpaid');
    const block=object(await this.call('onxc_blockByHeight',[p.block_height]));
    const blockHash=normalize32(p.block_hash);
    if(normalize32(block.hash)!==blockHash)throw new Error('Non-canonical observation');
    return {txHash:hash,blockHash,blockHeight:String(p.block_height),confirmations:p.confirmations,sender:normalize32(p.from),recipient:to,amountNano:amount.toString()};
  }
  async verifySettlement(txHash:string,to:string,amount:string,from:string,feeCap:string,confirmations:number):Promise<SettlementEvidence>{
    const p=await this.verifyPayment(txHash,to,amount,confirmations);
    if(p.sender!==normalize32(from)||p.amountNano!==uint64(amount,true).toString())throw new Error('Settlement does not match exact intent');
    const receipt=object(await this.call('onxc_getTransactionReceipt',['0x'+p.txHash]));
    if(receipt.status!=='0x1'||normalize32(receipt.transactionHash)!==p.txHash||normalize32(receipt.blockHash)!==p.blockHash||
       hexUint64(receipt.blockNumber).toString()!==p.blockHeight||normalize32(receipt.from)!==p.sender||normalize32(receipt.to)!==p.recipient)throw new Error('Receipt mismatch');
    const gas=hexUint64(receipt.gasUsed), price=hexUint64(receipt.effectiveGasPrice),fee=gas*price;
    if(gas!==TRANSFER_GAS||price===0n||fee!==uint64(feeCap,true))throw new Error('Fee requires manual reconciliation');
    return {...p,feeNano:fee.toString()};
  }
  async broadcast(raw:Buffer,expectedHash:string):Promise<void>{
    await this.assertTestnet();
    const data=object(await this.call('onxc_sendRawTransaction',[raw.toString('hex')]));
    if(normalize32(data.tx_hash)!==normalize32(expectedHash))throw new Error('Unexpected broadcast receipt; reconcile before retry');
  }
}
export class OnxcNodeQuorum {
  constructor(private readonly first:OnxcRpc,private readonly second:OnxcRpc,private readonly confirmations:number){
    if(first.name===second.name)throw new Error('Two independently operated endpoints required');
    if(!Number.isSafeInteger(confirmations)||confirmations<2||confirmations>10000)throw new Error('Invalid finality threshold');
  }
  async checkNetwork():Promise<void>{await Promise.all([this.first.assertTestnet(),this.second.assertTestnet()]);}
  async nonce(address:string):Promise<string>{
    const [a,b]=await Promise.all([this.first.nonce(address),this.second.nonce(address)]);
    if(a!==b)throw new Error('Nodes disagree on nonce');return a;
  }
  private agree<T extends PaymentEvidence>(a:T,b:T):T{
    const {confirmations:ac,...x}=a;const {confirmations:bc,...y}=b;
    if(JSON.stringify(x)!==JSON.stringify(y))throw new Error('Independent node observations disagree');
    return {...a,confirmations:Math.min(ac,bc)};
  }
  async verifyDeposit(hash:string,to:string):Promise<PaymentEvidence>{
    const [a,b]=await Promise.all([this.first.verifyPayment(hash,to,'1',this.confirmations),this.second.verifyPayment(hash,to,'1',this.confirmations)]);
    return this.agree(a,b);
  }
  async verifySettlement(hash:string,to:string,amount:string,from:string,feeCap:string):Promise<SettlementEvidence>{
    const [a,b]=await Promise.all([this.first.verifySettlement(hash,to,amount,from,feeCap,this.confirmations),this.second.verifySettlement(hash,to,amount,from,feeCap,this.confirmations)]);
    return this.agree(a,b);
  }
  async broadcast(raw:Buffer,hash:string):Promise<void>{
    await this.checkNetwork();
    await this.first.broadcast(raw,hash);
  }
}
