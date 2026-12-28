import https from 'node:https';
import { readFileSync } from 'node:fs';

export const HYBRID_GROUP = 'X25519MLKEM768';
export interface MtlsCredentials { ca: Buffer; cert: Buffer; key: Buffer; token: string }
export interface JsonTransport { post(body: unknown): Promise<unknown> }
const MAX_RESPONSE_BYTES = 1 << 20;
const TIMEOUT_MS = 10000;

/**
 * Standard hybrid TLS 1.3 (X25519 + ML-KEM-768) via OpenSSL.
 * No classical-only fallback, no unauthenticated endpoint, no redirects.
 * Client and server certificate authentication is separate (not necessarily PQ).
 */
export class HybridJsonClient implements JsonTransport {
  private readonly url: URL;
  constructor(endpoint: string, private readonly credentials: MtlsCredentials) {
    this.url = new URL(endpoint);
    if (this.url.protocol !== 'https:' || this.url.username || this.url.password || this.url.hash || this.url.search || !this.url.hostname) throw new Error('Configured HTTPS endpoint required');
    if (!credentials.ca.length || !credentials.cert.length || !credentials.key.length || !credentials.token.trim() || /[\r\n]/.test(credentials.token)) throw new Error('mTLS and scoped bearer credential required');
  }
  public get endpointHost(): string { return this.url.hostname.toLowerCase(); }
  public async post(body: unknown): Promise<unknown> {
    const encoded = Buffer.from(JSON.stringify(body),'utf8');
    if (encoded.length > MAX_RESPONSE_BYTES) throw new Error('Request too large');
    return await new Promise((resolve,reject) => {
      const req = https.request(this.url,{
        method:'POST', agent:false, rejectUnauthorized:true,
        minVersion:'TLSv1.3',maxVersion:'TLSv1.3',ecdhCurve:HYBRID_GROUP,
        ca:this.credentials.ca,cert:this.credentials.cert,key:this.credentials.key,
        headers:{'Content-Type':'application/json','Accept':'application/json','Authorization':'Bearer '+this.credentials.token,'Content-Length':encoded.length},
      },res=>{
        if(res.statusCode!==200){res.resume();reject(new Error('Authenticated service rejected request'));return;}
        const chunks:Buffer[]=[];let size=0;
        res.on('data',chunk=>{
          size+=chunk.length;
          if(size>MAX_RESPONSE_BYTES){req.destroy(new Error('Response too large'));return;}
          chunks.push(Buffer.from(chunk));
        });
        res.on('error',()=>reject(new Error('Authenticated response failed')));
        res.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))}catch{reject(new Error('Invalid authenticated JSON'))}});
      });
      const timeout=setTimeout(()=>req.destroy(new Error('Authenticated request timeout')),TIMEOUT_MS);
      req.on('close',()=>clearTimeout(timeout));
      req.on('error',()=>reject(new Error('Authenticated hybrid TLS request failed')));
      req.end(encoded);
    });
  }
}
export function readMtlsCredentials(env:NodeJS.ProcessEnv,prefix:string):MtlsCredentials {
  const read=(suffix:string)=>{const file=env[prefix+suffix];if(!file) throw new Error('Missing credential file: '+prefix+suffix);return readFileSync(file)};
  return {ca:read('_CA_FILE'),cert:read('_CERT_FILE'),key:read('_KEY_FILE'),token:read('_TOKEN_FILE').toString('utf8').trim()};
}
export function object(value:unknown):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid authenticated response shape');
  return value as Record<string,unknown>;
}
