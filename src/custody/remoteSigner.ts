import { randomBytes, verify } from 'node:crypto';
import type { JsonTransport } from '../transport/hybridJsonClient.js';
import { object } from '../transport/hybridJsonClient.js';
import { addressFromPublicKey, publicKeyObject, signingPayload, verifyAndEncodeTransfer, type TransferIntent, type SignedTransfer } from '../onxc/transaction.js';

/** OENEXA KMS endpoint wire contract (oenexa-node/internal/consensus/kms_client.go).
 * Never accepts a secret key. A valid remote signature proves control of the
 * configured public key; does NOT establish HSM attestation or genuine MPC.
 */
export class RemoteOnxcSigner {
  private readonly rawKey:Buffer;
  public readonly address:string;
  constructor(private readonly transport:JsonTransport,public readonly keyUri:string,publicKey:Buffer){
    if(!keyUri||keyUri.length>512||keyUri.trim()!==keyUri)throw new Error('Trusted custody key URI required');
    this.rawKey=Buffer.from(publicKey);
    this.address=addressFromPublicKey(this.rawKey);
  }
  public get publicKey():Buffer{return Buffer.from(this.rawKey)}
  private async requestSignature(payload:Buffer):Promise<Buffer>{
    const result=object(await this.transport.post({key_uri:this.keyUri,payload_base64:payload.toString('base64')}));
    const encoded=result.signature_base64;
    if(typeof encoded!=='string'||encoded.length!==4412||!(/^[A-Za-z0-9+/]+={0,2}$/).test(encoded))throw new Error('Invalid remote signature encoding');
    const signature=Buffer.from(encoded,'base64');
    if(signature.toString('base64')!==encoded)throw new Error('Non-canonical signature encoding');
    return signature;
  }
  async proveControl(genesis:string):Promise<void>{
    const payload=Buffer.concat([Buffer.from('oenexa.wallet.testnet.key-proof.v1:'+genesis+':'+this.address+':'),randomBytes(32)]);
    if(!verify(null,payload,publicKeyObject(this.rawKey),await this.requestSignature(payload)))throw new Error('Remote key proof failed');
  }
  async signTransfer(intent:TransferIntent):Promise<SignedTransfer>{
    if(intent.from!==this.address||!intent.publicKey.equals(this.rawKey))throw new Error('Signer key mismatch');
    return verifyAndEncodeTransfer(intent,await this.requestSignature(signingPayload(intent)));
  }
}
