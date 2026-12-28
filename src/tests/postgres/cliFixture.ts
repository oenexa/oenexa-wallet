// Test-only loopback HTTPS fixture. Never points to a real chain or KMS.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { HYBRID_GROUP } from '../../transport/hybridJsonClient.js';

type Reply = unknown;
export async function makeCliFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'oenexa-cli-fixture-'));
  const servers: https.Server[] = [];
  const failures: string[] = [];
  const path = (name: string) => join(dir, name);
  const write = (name: string, value: string | Buffer) => {
    const file = path(name);
    writeFileSync(file, value, { mode: 0o600 });
    return file;
  };
  const read = (name: string) => readFileSync(path(name));
  const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });
  async function close() {
    await Promise.all(servers.map(server => new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    })));
    rmSync(dir, { recursive: true, force: true });
  }
  try {
    openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key',
      '-out', 'ca.crt', '-days', '1', '-subj', '/CN=Disposable CLI Test CA');
    const certificate = (name: string, ext: string) => {
      openssl('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', name+'.key',
        '-out', name+'.csr', '-subj', '/CN='+name);
      write(name+'.ext', ext);
      openssl('x509', '-req', '-in', name+'.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key',
        '-CAcreateserial', '-out', name+'.crt', '-days', '1', '-extfile', name+'.ext');
    };
    certificate('server', 'subjectAltName=IP:127.0.0.1,DNS:localhost\nextendedKeyUsage=serverAuth\n');
    for (const name of ['rpc-a', 'rpc-b', 'kms']) certificate(name, 'extendedKeyUsage=clientAuth\n');
    async function listen(name: 'rpc-a'|'rpc-b'|'kms', handler: (body: unknown) => Reply) {
      const token = randomBytes(32).toString('hex');
      const server = https.createServer({ key: read('server.key'), cert: read('server.crt'),
        ca: read('ca.crt'), requestCert: true, rejectUnauthorized: true,
        minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ecdhCurve: HYBRID_GROUP }, async (req, res) => {
        if (req.method !== 'POST' || !(req.socket as TLSSocket).authorized ||
            (req.socket as TLSSocket).getPeerCertificate().subject?.CN !== name ||
            req.headers.authorization !== 'Bearer '+token) {
          res.writeHead(401).end(); return;
        }
        try {
          const chunks: Buffer[] = [];
          for await (const part of req) chunks.push(Buffer.from(part));
          const result = handler(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          // Undefined deliberately models a transport failure after accepting a broadcast.
          if (result === undefined) { req.socket.destroy(); return; }
          res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify(result));
        } catch (error) {
          failures.push(name+': '+String(error));
          res.writeHead(500).end();
        }
      });
      servers.push(server);
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const prefix = 'ONXC_TESTNET_'+name.replace('-', '_').toUpperCase();
      // Different DNS names satisfy the CLI interface, but both are deliberately
      // loopback fixtures, not independently operated nodes.
      return {
        [prefix+'_URL']: 'https://'+(name === 'rpc-b' ? 'localhost' : '127.0.0.1')+':'+(server.address() as AddressInfo).port,
        [prefix+'_CA_FILE']: path('ca.crt'),
        [prefix+'_CERT_FILE']: path(name+'.crt'),
        [prefix+'_KEY_FILE']: path(name+'.key'),
        [prefix+'_TOKEN_FILE']: write(name+'.token', token),
      };
    }
    return { write, listen, close, failures };
  } catch (error) {
    await close();
    throw error;
  }
}
