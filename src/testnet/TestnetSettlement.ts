import { PostgresTestnetLedger } from '../persistence/PostgresTestnetLedger.js';
import { RemoteOnxcSigner } from '../custody/remoteSigner.js';
import { OnxcNodeQuorum } from '../onxc/verifiedRpc.js';
import { TestnetApprovals } from '../security/testnetApprovals.js';
import { verifyAndEncodeTransfer } from '../onxc/transaction.js';
import { normalize32 } from '../onxc/units.js';

/** Trusted operator boundary: no public API, no supplied chain evidence, no mainnet. */
export class TestnetSettlement {
  constructor(private readonly ledger:PostgresTestnetLedger,private readonly nodes:OnxcNodeQuorum,
    private readonly signer:RemoteOnxcSigner,private readonly approvals:TestnetApprovals,
    private readonly genesis:string,private readonly broadcastEnabled:boolean){}
  async checkNetwork():Promise<void>{await this.nodes.checkNetwork();}
  async initialize():Promise<void>{
    await this.checkNetwork();
    await this.ledger.bindNetwork(this.genesis,this.signer.keyUri);
  }
  async register(owner:string,depositSigner:RemoteOnxcSigner):Promise<string>{
    await this.checkNetwork();
    await depositSigner.proveControl(this.genesis);
    return this.ledger.registerDepositAddress(owner,depositSigner.keyUri,depositSigner.publicKey);
  }
  async creditDeposit(hash:string,to:string):Promise<string>{
    const evidence=await this.nodes.verifyDeposit(normalize32(hash),normalize32(to));
    return this.ledger.creditVerifiedDeposit(evidence);
  }
  async prepare(rawApproval:unknown){
    const {intent,digest}=this.approvals.verify(rawApproval);
    if(intent.from!==this.signer.address)throw new Error('Approval not for configured signer');
    const existing=await this.ledger.getWithdrawal(intent.id);
    if(existing){if(existing.digest!==digest)throw new Error('Approval conflict');return existing;}
    if(await this.nodes.nonce(intent.from)!==intent.nonce)throw new Error('Approval nonce not current on both nodes');
    return this.ledger.prepare(intent,digest,this.signer.publicKey);
  }
  async sign(rawApproval:unknown){
    const {intent,digest}=this.approvals.verify(rawApproval);
    const prepared=await this.ledger.getWithdrawal(intent.id);
    if(!prepared||prepared.digest!==digest||prepared.intent.from!==this.signer.address)throw new Error('Matching durable hold required');
    if(prepared.state!=='PREPARED')return prepared;
    if(await this.nodes.nonce(prepared.intent.from)!==prepared.intent.nonce)throw new Error('Nonce changed; reconcile hold');
    return this.ledger.persistSigned(intent.id,await this.signer.signTransfer(prepared.intent));
  }
  async broadcast(id:string):Promise<string>{
    if(!this.broadcastEnabled)throw new Error('Testnet broadcast disabled');
    const w=await this.ledger.getWithdrawal(id);
    if(!w||!w.raw||!w.hash||w.state==='PREPARED')throw new Error('Persisted signed transaction required');
    if(w.state==='SETTLED')return w.hash;
    if(w.expiresAt<=Date.now())throw new Error('Approval expired; reconcile existing hash');
    // Re-verify persisted bytes, not a caller-provided transaction. ONXTX01 ends in signature + hash.
    const expected=verifyAndEncodeTransfer(w.intent,w.raw.subarray(w.raw.length-32-3309,w.raw.length-32));
    if(expected.hash!==w.hash||!expected.raw.equals(w.raw))throw new Error('Stored transaction integrity check failed');
    await this.nodes.broadcast(w.raw,w.hash);
    await this.ledger.markBroadcast(id);
    return w.hash;
  }
  async settle(id:string):Promise<string>{
    const w=await this.ledger.getWithdrawal(id);
    if(!w?.hash||w.state==='PREPARED')throw new Error('Signed withdrawal required');
    return this.ledger.settleVerified(id,await this.nodes.verifySettlement(w.hash,w.intent.to,w.intent.amountNano,w.intent.from,w.feeCapNano));
  }
  async balance(owner:string){return this.ledger.getBalance(owner);}
}
