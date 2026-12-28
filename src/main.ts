import { createWalletServer, type RuntimeMode } from './http/createWalletServer.js';

const mode: RuntimeMode = process.env.NODE_ENV === 'development' && process.env.WALLET_SIMULATION === 'true'
  ? 'simulation' : 'disabled';
const port = Number(process.env.PORT ?? '8089');
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
const server = createWalletServer(mode);
server.listen(port, mode === 'simulation' ? '127.0.0.1' : '0.0.0.0', () => {
  console.log(`[oenexa-wallet] ${mode}; production custody unavailable; listening on ${port}`);
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close());
}
