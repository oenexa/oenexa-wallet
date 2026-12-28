// Disposable local CI PostgreSQL only. No destructive reset; fails if roles/database exist.
import pg from 'pg';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const base=new URL(process.env.WALLET_PG_TEST_ADMIN_URL ?? '');
if(process.env.WALLET_DISPOSABLE_DB!=='true'||base.hostname!=='127.0.0.1'||base.pathname!=='/postgres'||base.search||base.hash)throw new Error('Disposable loopback test server required');
const {Client}=pg;
const ownerPassword=randomBytes(32).toString('hex'),appPassword=randomBytes(32).toString('hex');
const admin=new Client({connectionString:base.href,connectionTimeoutMillis:3000});
await admin.connect();
try{
  await admin.query('CREATE ROLE wallet_testnet_app NOLOGIN');
  await admin.query("CREATE ROLE wallet_testnet_owner LOGIN PASSWORD '"+ownerPassword+"'");
  await admin.query("CREATE ROLE wallet_testnet_ci LOGIN PASSWORD '"+appPassword+"'");
  await admin.query('GRANT wallet_testnet_app TO wallet_testnet_ci');
  await admin.query('CREATE DATABASE oenexa_wallet_testnet OWNER wallet_testnet_owner');
}finally{await admin.end();}
const owner=new URL(base);owner.pathname='/oenexa_wallet_testnet';owner.username='wallet_testnet_owner';owner.password=ownerPassword;
const migration=new Client({connectionString:owner.href});
await migration.connect();
try{
  await migration.query(readFileSync('migrations/001_onxc_testnet_wallet.sql','utf8'));
  await migration.query(readFileSync('migrations/grant-testnet-app.sql','utf8'));
}finally{await migration.end();}
const app=new URL(owner);app.username='wallet_testnet_ci';app.password=appPassword;
const result=spawnSync('npm',['run','test:postgres'],{stdio:'inherit',env:{...process.env,WALLET_TEST_DATABASE_URL:app.href}});
process.exitCode=result.status??1;
