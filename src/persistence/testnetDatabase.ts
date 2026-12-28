import { Pool, type PoolClient, type PoolConfig } from 'pg';
import { readFileSync } from 'node:fs';

/** Testnet only. Operator must provision dedicated non-superuser DB/role. */
export async function connectTestnetDatabase(config: PoolConfig): Promise<Pool> {
  const pool = new Pool({ ...config, max: 5, connectionTimeoutMillis: 5000, statement_timeout: 10000, idle_in_transaction_session_timeout: 12000 });
  try {
    const { rows } = await pool.query<{ db: string; elevated: boolean; member: boolean; owner: boolean }>(
      "SELECT current_database() AS db, (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls) AS elevated, pg_has_role(current_user,'wallet_testnet_app','USAGE') AS member, (pg_has_role(current_user,(SELECT datdba FROM pg_database WHERE datname=current_database()),'MEMBER') OR has_schema_privilege(current_user,'wallet_testnet','CREATE')) AS owner FROM pg_roles WHERE rolname=current_user",
    );
    if (rows[0]?.db !== 'oenexa_wallet_testnet' || rows[0]?.elevated !== false || rows[0]?.member !== true || rows[0]?.owner !== false) throw new Error('Testnet database or least privilege role required');
    await pool.query('SELECT id FROM wallet_testnet.journals LIMIT 1');
    return pool;
  } catch (error) {
    await pool.end();
    throw error;
  }
}

/** Loopback plaintext permitted only for an explicitly local testnet database; other hosts require CA validation. */
export function databaseConfig(env: NodeJS.ProcessEnv): PoolConfig {
  const url = new URL(env.ONXC_TESTNET_DATABASE_URL ?? '');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.pathname !== '/oenexa_wallet_testnet' ||
      url.search || url.hash || !url.username || !url.password) throw new Error('Dedicated testnet database URL required (no URL overrides)');
  const loopback = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  const local = env.ONXC_TESTNET_LOCAL_DB === 'true' && loopback;
  if (!local && !env.ONXC_TESTNET_DB_CA_FILE) throw new Error('Database CA file required');
  return {
    connectionString: url.toString(),
    ssl: local ? false : { rejectUnauthorized: true, ca: readFileSync(env.ONXC_TESTNET_DB_CA_FILE!, 'utf8') },
  };
}

/** A single transaction-scoped lock protects journal balance checks across connections and processes.
 * Intentional conservative baseline; replace only with reviewed account-lock partitioning.
 */
export async function writerTransaction<T>(pool: Pool, action: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(79460520, 2)');
    const result = await action(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally { client.release(); }
}
