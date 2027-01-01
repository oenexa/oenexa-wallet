# OENEXA Wallet Service

**Custody and ledger prototype — not ready for funds; not quantum-safe end to end.**

This service models wallet accounts, multi-asset double-entry journals, transaction holds, custody-policy approvals, P2P escrow and asset discovery. The isolated ONXC testnet operator workflow now has a PostgreSQL journal, an external ML-DSA-65 signer adapter, and authenticated hybrid-TLS RPC settlement. It does not have configured or independently verified custody, a production gateway, or verified reserves. The simulation ledger remains entirely separate.

## Run locally

Requires Node.js 24 (24.6 or newer) for native ML-DSA crypto support.

```sh
npm ci
npm run typecheck
npm test
npm run build
npm start
```

By default, the HTTP server only exposes health, security status and the static asset registry. Readiness is **503**. All user-specific and financial HTTP operations are intentionally disabled. Never send funds to any `demo_` address.

For a **local-only demo** of the sample dashboard:

```sh
NODE_ENV=development WALLET_SIMULATION=true npm start
```

This binds to loopback and uses demo data, not live holdings. Transaction creation and withdrawal evaluation remain disabled over HTTP.

## Structure

| Module | Responsibility |
|---|---|
| `src/domain` | Domain types, events, strict decimal amounts |
| `src/application` | Service composition with one shared ledger |
| `src/service` | Accounting, workflows, prototype custody and risk |
| `src/security` | Real ML-DSA-65 public-key approval verification |
| `src/persistence` and `migrations` | Isolated PostgreSQL testnet journal, evidence, holds and outbox |
| `src/onxc`, `src/custody`, `src/transport` | Native ONXC transfer codec, external signing and hybrid TLS |
| `src/testnet` | Explicitly opted-in testnet operator CLI (not an HTTP API) |
| `src/http` | Fail-closed routes and security status |
| `src/main.ts` | Process entry point; importing `src/index.ts` does not start a server |
| `src/tests` | Unit, security regression and isolated CLI/PostgreSQL lifecycle tests |

## Documentation

- [Architecture and runtime contract](docs/ARCHITECTURE.md)
- [Quantum and financial security review](docs/SECURITY_REVIEW.md)
- [Testnet operator runbook and launch gates](docs/TESTNET_VALIDATION.md)
- [Live ONXC testnet execution checklist](docs/LIVE_TESTNET_TODO.md)
- [Developer handbook](docs/developer-handbook/README.md)
- [HTTP API](api/v1/openapi.json)

**Do not enable real custody or market this service as quantum-resistant until the production gates in the security review have been completed and independently audited.**
