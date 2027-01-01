import { readFileSync } from 'node:fs';
import { HybridJsonClient, readMtlsCredentials } from '../transport/hybridJsonClient.js';
import { OnxcRpc, OnxcNodeQuorum } from '../onxc/verifiedRpc.js';
import { RemoteOnxcSigner } from '../custody/remoteSigner.js';
import { TestnetApprovals } from '../security/testnetApprovals.js';
import { normalize32, uint64 } from '../onxc/units.js';
import { databaseConfig, connectTestnetDatabase } from '../persistence/testnetDatabase.js';
import { PostgresTestnetLedger, type PreparedWithdrawal } from '../persistence/PostgresTestnetLedger.js';
import { TestnetSettlement } from './TestnetSettlement.js';

const env=process.env;
function required(name:string):string{const value=env[name];if(!value)throw new Error('Missing configuration: '+name);return value;}
function file(name:string){return readFileSync(required(name));}
function transport(name:string){return new HybridJsonClient(required(name+'_URL'),readMtlsCredentials(env,name));}
function publicKey(path:string):Buffer{
  const key=readFileSync(path);
  if(key.length===1952)return key;
  const hex=key.toString('utf8').trim();
  if(!/^[a-fA-F0-9]{3904}$/.test(hex))throw new Error('Expected raw 1952-byte or hex ML-DSA-65 public key');
  return Buffer.from(hex,'hex');
}
function approval(path:string):unknown{
  const b=readFileSync(path);if(b.length>32768)throw new Error('Approval file too large');return JSON.parse(b.toString('utf8'));
}
function summary(w:PreparedWithdrawal){return {id:w.id,state:w.state,hash:w.hash,amountNano:w.intent.amountNano,feeCapNano:w.feeCapNano};}
async function run(){
  if(env.ONXC_TESTNET_ENABLED!=='true')throw new Error('Explicit testnet opt-in required');
  const [command,...args]=process.argv.slice(2);
  const arity:Record<string,number>={'check-network':0,'check-nonce':1,'register':3,'verify-deposit':2,'prepare':1,'sign':1,'broadcast':1,'settle':1,'balance':1};
  if(!Object.hasOwn(arity,command)||args.length!==arity[command])throw new Error('Expected operator testnet command and arguments');
  const genesis=normalize32(required('ONXC_TESTNET_GENESIS_HASH'));
  const rpcA=transport('ONXC_TESTNET_RPC_A'),rpcB=transport('ONXC_TESTNET_RPC_B');
  const nodes=new OnxcNodeQuorum(new OnxcRpc(rpcA.endpointHost,rpcA,genesis),new OnxcRpc(rpcB.endpointHost,rpcB,genesis),Number(required('ONXC_TESTNET_CONFIRMATIONS')));
  if(command==='check-network'){await nodes.checkNetwork();console.log(JSON.stringify({chainId:2,genesis,networkVerified:true}));return;}
  // Read-only interoperability preflight; intentionally precedes DB/KMS setup.
  if(command==='check-nonce'){
    const address=normalize32(args[0]);
    const nonce=await nodes.nonce(address);
    console.log(JSON.stringify({chainId:2,genesis,address,nonce,nonceVerified:true}));
    return;
  }
  const kms=transport('ONXC_TESTNET_KMS');
  const signer=new RemoteOnxcSigner(kms,required('ONXC_TESTNET_SIGNER_KEY_URI'),publicKey(required('ONXC_TESTNET_SIGNER_PUBLIC_KEY_FILE')));
  const approvers=new TestnetApprovals(file('ONXC_TESTNET_RISK_PUBLIC_KEY_FILE').toString('utf8'),file('ONXC_TESTNET_TREASURY_PUBLIC_KEY_FILE').toString('utf8'),genesis,
    uint64(required('ONXC_TESTNET_MAX_AMOUNT_NANO'),true),uint64(required('ONXC_TESTNET_MAX_FEE_NANO'),true));
  const pool=await connectTestnetDatabase(databaseConfig(env));
  try{
    const ledger=new PostgresTestnetLedger(pool,signer.address);
    const workflow=new TestnetSettlement(ledger,nodes,signer,approvers,genesis,env.ONXC_TESTNET_BROADCAST_ENABLED==='true');
    await workflow.initialize();
    let result:unknown;
    switch(command){
      case 'register': result={address:await workflow.register(args[0],new RemoteOnxcSigner(kms,args[1],publicKey(args[2])))};break;
      case 'verify-deposit': result={journalId:await workflow.creditDeposit(args[0],args[1])};break;
      case 'prepare':result=summary(await workflow.prepare(approval(args[0])));break;
      case 'sign':result=summary(await workflow.sign(approval(args[0])));break;
      case 'broadcast':result={hash:await workflow.broadcast(args[0])};break;
      case 'settle':result={journalId:await workflow.settle(args[0])};break;
      case 'balance':result=await workflow.balance(args[0]);break;
    }
    console.log(JSON.stringify(result));
  }finally{await pool.end();}
}
run().catch(()=>{console.error('Testnet operation rejected or incomplete. Do not retry with a new transaction; inspect securely and reconcile the existing operation.');process.exitCode=1;});
