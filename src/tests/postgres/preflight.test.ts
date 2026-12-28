import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { makeCliFixture } from './cliFixture.js';

// Same compiled CLI/HTTPS fixture infrastructure as the database suite, but
// deliberately no DB, key-provider, approval, or broadcast configuration.
it('checks real hybrid-TLS RPC contract read-only without any DB or signer credentials', async () => {
  const fixture = await makeCliFixture();
  const run = promisify(execFile);
  const genesis = randomBytes(32).toString('hex');
  const reserve = randomBytes(32).toString('hex');
  const differentAddress = randomBytes(32).toString('hex');
  let fault: 'chain'|'echo-missing'|'echo-wrong'|'unsafe'|'nonce'|undefined;
  const methods: string[] = [];
  try {
    const rpc = (name: 'a'|'b') => (value: unknown) => {
      const req = value as {jsonrpc: string; id: string; method: string; params: unknown[]};
      expect(req.jsonrpc).toBe('2.0');
      methods.push(req.method);
      let result: unknown;
      switch (req.method) {
        case 'onxc_chainInfo': {
          const id = name==='b' && fault==='chain' ? 1 : 2;
          result = {chainId:String(id),chain_id:id};
          break;
        }
        case 'onxc_blockByHeight':
          expect(req.params).toEqual([0]);
          result={hash:'0x'+genesis};
          break;
        case 'onxc_getTransactionCount':
          expect(req.params).toEqual(['0x'+reserve]);
          if (name==='b' && fault==='echo-missing') result={nonce:7};
          else if (name==='b' && fault==='echo-wrong') result={address:differentAddress,nonce:7};
          else if (name==='b' && fault==='unsafe') result={address:reserve,nonce:Number.MAX_SAFE_INTEGER+1};
          else result={address:'0x'+reserve,nonce:name==='b'&&fault==='nonce'?8:7};
          break;
        default: throw Error('Read-only preflight attempted unexpected RPC method');
      }
      return {jsonrpc:'2.0',id:req.id,result};
    };
    const env: NodeJS.ProcessEnv = {
      ONXC_TESTNET_ENABLED:'true',ONXC_TESTNET_GENESIS_HASH:genesis,ONXC_TESTNET_CONFIRMATIONS:'10',
      ...await fixture.listen('rpc-a',rpc('a')),
      ...await fixture.listen('rpc-b',rpc('b')),
    };
    // Not inheriting process.env makes a DB, signer, or external credential
    // impossible for these subprocesses to obtain.
    const cli=(args:string[], overrides:NodeJS.ProcessEnv={})=>run(process.execPath,['dist/testnet/cli.js',...args],{env:{...env,...overrides},timeout:20000});
    const rejected=async(args:string[],overrides?:NodeJS.ProcessEnv)=>{
      await expect(cli(args,overrides)).rejects.toMatchObject({
        code:1,stdout:'',stderr:expect.stringContaining('Testnet operation rejected')
      });
    };
    await rejected(['check-nonce',reserve],{ONXC_TESTNET_ENABLED:'false'});
    await rejected(['check-nonce','invalid']);
    expect(methods).toEqual([]);
    expect(JSON.parse((await cli(['check-network'])).stdout)).toEqual({chainId:2,genesis,networkVerified:true});
    await rejected(['check-nonce',reserve],{ONXC_TESTNET_GENESIS_HASH:differentAddress});
    for(const mode of ['chain','echo-missing','echo-wrong','unsafe','nonce'] as const){
      fault=mode;
      await rejected(['check-nonce',reserve]);
    }
    fault=undefined;
    expect(JSON.parse((await cli(['check-nonce','0x'+reserve.toUpperCase()])).stdout)).toEqual({
      chainId:2,genesis,address:reserve,nonce:'7',nonceVerified:true
    });
    expect(new Set(methods)).toEqual(new Set(['onxc_chainInfo','onxc_blockByHeight','onxc_getTransactionCount']));
    expect(fixture.failures).toEqual([]);
  } finally { await fixture.close(); }
}, 60000);
