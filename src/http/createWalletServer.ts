import http from 'node:http';
import { createWalletServices, type WalletServices } from '../application/createWalletServices.js';
import type { HoldingsTab } from '../service/DashboardBootstrapService.js';

export type RuntimeMode = 'disabled' | 'simulation';

const demoRoutes = new Set(['/dashboard/bootstrap', '/withdraw/evaluate', '/transaction/create', '/por/latest']);
const tabs = new Set(['holding', 'hot', 'new', 'favorites', 'top_gainers', 'volume_24h']);

function send(res: http.ServerResponse, code: number, data: unknown): void {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(data));
}

export function securityStatus(mode: RuntimeMode) {
  return {
    service: 'oenexa-wallet', mode, productionReady: false, quantumSafe: false,
    postQuantum: { approvalVerifier: 'ML-DSA-65', configured: false, onChainSigning: 'TESTNET_ADAPTER_UNCONFIGURED', mlKem: 'TESTNET_HYBRID_TLS_UNCONFIGURED' },
    testnetLedger: 'IMPLEMENTED_UNCONFIGURED',
    unavailable: ['production-durable-ledger', 'trusted-identity', 'chain-custody', 'verified-settlement', 'independent-reserves'],
  };
}

/** The HTTP boundary deliberately exposes no money-moving or user-specific operations. */
export function createWalletServer(mode: RuntimeMode = 'disabled', services: WalletServices = createWalletServices()): http.Server {
  return http.createServer((req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;
      const { method } = req;
      if (method === 'GET' && ['/health', '/api/health/live'].includes(path)) {
        return send(res, 200, { status: 'UP', ...securityStatus(mode) });
      }
      if (method === 'GET' && path === '/api/health/ready') {
        return send(res, mode === 'simulation' ? 200 : 503, { status: mode === 'simulation' ? 'SIMULATION_ONLY' : 'NOT_READY', ...securityStatus(mode) });
      }
      const route = path.replace(/^\/api\/(?:v1\/)?wallet(?=\/)/, '');
      if (method === 'GET' && route === '/security/status') return send(res, 200, securityStatus(mode));
      if (method === 'GET' && route === '/config/assets') {
        return send(res, 200, { success: true, data: services.digitalAssets.getAllAssets(), total: services.digitalAssets.getTotalCount(), custodyEnabled: false });
      }
      if (demoRoutes.has(route)) {
        // Even in local simulation, accept no untrusted transaction or approval requests.
        if (mode === 'simulation' && method === 'GET' && route === '/dashboard/bootstrap') {
          const tab = url.searchParams.get('tab') || 'holding';
          if (!tabs.has(tab)) return send(res, 400, { success: false, error: 'Invalid tab' });
          const data = services.dashboardBootstrap.getDashboardBootstrap({ userId: 'demo_user', tab: tab as HoldingsTab, hideSmallBalances: url.searchParams.get('hideSmallBalances') === 'true' });
          return send(res, 200, { success: true, simulated: true, data });
        }
        return send(res, 503, { success: false, error: 'Wallet operation disabled: production integrations unavailable' });
      }
      return send(res, 404, { success: false, error: 'Endpoint not found' });
    } catch {
      return send(res, 400, { success: false, error: 'Invalid request' });
    }
  });
}
