import { it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { HybridJsonClient, HYBRID_GROUP } from '../transport/hybridJsonClient.js';

it('requires real hybrid TLS 1.3, client certificates, and token; refuses classical-only peers',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'oenexa-tls-'));
  const openssl=(...args:string[])=>execFileSync('openssl',args,{cwd:dir,stdio:'ignore'});
  const read=(name:string)=>readFileSync(join(dir,name));
  try{
    openssl('req','-x509','-newkey','rsa:2048','-nodes','-keyout','ca.key','-out','ca.crt','-days','1','-subj','/CN=Ephemeral Wallet Test CA');
    for(const who of ['server','client']){
      openssl('req','-new','-newkey','rsa:2048','-nodes','-keyout',who+'.key','-out',who+'.csr','-subj','/CN='+who);
      writeFileSync(join(dir,who+'.ext'),who==='server'?'subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n':'extendedKeyUsage=clientAuth\n');
      openssl('x509','-req','-in',who+'.csr','-CA','ca.crt','-CAkey','ca.key','-CAcreateserial','-out',who+'.crt','-days','1','-extfile',who+'.ext');
    }
    for(const curve of [HYBRID_GROUP,'X25519']){
      const server=https.createServer({key:read('server.key'),cert:read('server.crt'),ca:read('ca.crt'),requestCert:true,rejectUnauthorized:true,minVersion:'TLSv1.3',maxVersion:'TLSv1.3',ecdhCurve:curve},(req,res)=>{
        if(req.headers.authorization!=='Bearer ephemeral-test'){res.writeHead(401);res.end();return;}
        req.resume();req.on('end',()=>{res.writeHead(200,{'Content-Type':'application/json'});res.end('{"ok":true}');});
      });
      await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
      try{
        const endpoint='https://127.0.0.1:'+(server.address() as AddressInfo).port;
        const client=new HybridJsonClient(endpoint,{ca:read('ca.crt'),cert:read('client.crt'),key:read('client.key'),token:'ephemeral-test'});
        if(curve===HYBRID_GROUP){
          expect(await client.post({hello:'test'})).toEqual({ok:true});
          const invalid=new HybridJsonClient(endpoint,{ca:read('ca.crt'),cert:read('client.crt'),key:read('client.key'),token:'bad'});
          await expect(invalid.post({})).rejects.toThrow();
        }else await expect(client.post({})).rejects.toThrow(/hybrid TLS/);
      }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
},15000);
