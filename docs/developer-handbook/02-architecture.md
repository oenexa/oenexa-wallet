# 02 — Service architecture and logical diagrams

[Handbook index](README.md) · [Previous: history](01-development-history.md) · [Next: wallet logic](03-wallet-logic.md)

## First principles: separate three truths

- **Customer accounting:** journals represent the service's obligation to a customer; balances are a derived view.
- **Custody:** a real signer must control the chain key, enforce spending policy independently and prove key provenance; a signature proves knowledge/control, not physical hardware or ownership of funds.
- **Chain settlement:** validators decide what actually moves. A locally generated signature, receipt string or internal debit is not settlement.

OENEXA is designing a custodial service, not an end-user secret-key vault. A user ID is not a cryptographic identity, a wallet account is not a chain address, and an API caller is not inherently an authorized operator.

## What runs today: separate runtime tracks

```mermaid
flowchart TB
    subgraph Prototype["Merged prototype — ordinary process"]
        Main["src/main.ts"] --> HTTP["createWalletServer"]
        HTTP --> Status["Liveness / readiness / status / asset registry"]
        HTTP --> Dash["Opt-in local demo dashboard"]
        HTTP -. "Financial routes denied" .-> Deny["503"]
        Compose["createWalletServices"] --> Wallet["WalletService"]
        Compose --> Tx["TransactionStateMachine"]
        Compose --> P2P["P2pEscrowService"]
        Compose --> Other["Risk, reserve, custody policy, events"]
        Wallet --> Mem["Shared memory ledger"]
        Tx --> Mem
        P2P --> Mem
        Other -. "Simulated evidence" .-> Mem
        HTTP --> Compose
    end
    subgraph Candidate["PR 2 — separate testnet process"]
        CLI["src/testnet/cli.ts"] --> Workflow["TestnetSettlement"]
        Workflow --> Approval["TestnetApprovals"]
        Workflow --> Codec["Native transfer codec"]
        Workflow --> Ledger["PostgresTestnetLedger"]
        Workflow --> Quorum["OnxcNodeQuorum"]
        Workflow --> Signer["RemoteOnxcSigner"]
        Ledger --> Journal["testnetJournal"]
        Journal --> PG[("Dedicated wallet_testnet schema")]
        Quorum --> TLS["HybridJsonClient"]
        Signer --> TLS
    end
    subgraph External["External trust domains — not provisioned / verified"]
        TLS --> A["Node A"]
        TLS --> B["Node B"]
        TLS --> KMS["KMS/HSM signing endpoint"]
        Independent["Risk & treasury sign independently"] --> Approval
    end
```

No edge connects the public HTTP service to the testnet candidate. That isolation is a deliberate release control. Operators must not import memory balances or `demo_` addresses into PostgreSQL. There is no live customer-facing transaction endpoint, asynchronous indexer or automatic sweep service in the candidate.

### Runtime entry points and dependency direction

| Module | Responsibility | Developer constraint |
| --- | --- | --- |
| [src/index.ts](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/index.ts) | Library export surface | Import must not bind a socket or connect to live infrastructure |
| [src/main.ts](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/main.ts) | Explicit HTTP process startup, port validation and signal handling | Production default host 0.0.0.0, port 8089; simulation binds loopback |
| [src/http/createWalletServer.ts](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/http/createWalletServer.ts) | Route allow/deny and status JSON | No body-driven money operations or external trusted identity |
| [src/application/createWalletServices.ts](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/application/createWalletServices.ts) | Composition and dependency injection | Shared in-memory ledger for wallet, transaction and escrow |
| src/domain | Types, event definitions, exact simulation amounts | Pure validation and representation, no network side effects |
| src/service, src/registry | Modelled financial and product services; static asset metadata | Not a real custody or settlement implementation |
| [src/testnet/cli.ts](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/testnet/cli.ts), [TestnetSettlement.ts](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/testnet/TestnetSettlement.ts) | Dedicated opt-in operator boundary and orchestration | No HTTP customer authentication; CLI host/runtime is trusted |
| src/persistence, migrations | DB connection, transactions, journaling and state | No direct balance update; transaction integrity at service and DB levels |
| src/onxc | Native amounts, codec, RPC response validation | Testnet chain ID 2, native transfer only |
| src/security, src/custody, src/transport | Approval verification, external signer contract, transport | Separate signing intent, chain signature, transport authentication |
| api, events, deploy, monitoring, .github | Interface catalogue and infrastructure/CI templates | These are contract/operational assets, not proof of deployed infrastructure |

### Runtime contract

| HTTP request | Disabled/default mode | Development simulation |
| --- | --- | --- |
| GET /health or /api/health/live | 200 UP | 200 UP |
| GET /api/health/ready | 503 NOT_READY | 200 SIMULATION_ONLY |
| GET /security/status | 200; productionReady=false, quantumSafe=false | same flags |
| GET /config/assets | 200; static metadata, custodyEnabled=false | same |
| GET /dashboard/bootstrap | 503 | 200 simulated demo_user; validates tab |
| /withdraw/evaluate, /transaction/create, /por/latest | 503 | 503 |
| Other routes | 404 | 404 |

Wallet route suffixes also support the implemented `/api/wallet` or `/api/v1/wallet` prefix. Health readiness in simulation is not production readiness. Response headers set no-store and nosniff. No permissive CORS or public authenticated finance gateway is implemented. See the [API contract](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/api/v1/openapi.json).

## Trust boundary and failure logic

| Boundary | Trusted evidence | Never trust |
| --- | --- | --- |
| Customer-to-HTTP (future) | Verified IAM ownership and action-bound MFA | User-supplied identity, balance, approvals or confirmation counts |
| Operator-to-candidate | Controlled testnet host and independent signatures over exact intent | A supplied amount or receipt as proof; CLI access as production IAM |
| Wallet-to-RPC | CA/hostname validation, mTLS, scoped token, chain ID/genesis and matching finalized observations | A callback alone, one peer's assertion, a provisional response |
| Wallet-to-KMS | Configured key URI/public key, locally verified signature, mTLS/token | Claims of hardware provenance or MPC from signature success |
| App-to-DB | Dedicated DB, restricted role, transactions, durable evidence and constraints | Permission to insert rows as proof that an RPC event is genuine |
| Ledger-to-broker (future) | Committed outbox ID, at-least-once delivery with consumer idempotency | In-memory notification as source of financial truth |

When a node, verifier, signer or DB is unavailable, the correct default is to reject new operations or keep uncertain funds held. Never downgrade encryption or create a synthetic successful response. The database is trusted to persist state but not to independently validate chain evidence.

## Proposed production architecture — not implemented

```mermaid
flowchart LR
    User["Web / mobile consumer"] --> Gateway["Authenticated gateway + tenant authorization"]
    Gateway --> Policy["Risk/KYC/KYT + action-bound MFA"]
    Policy --> Orchestrator["Financial command service"]
    Orchestrator --> AuthLedger[("One authoritative financial ledger")]
    Orchestrator --> PolicySigner["Independent custody policy + attested signer"]
    PolicySigner --> Chains["Native network adapters"]
    Chains --> Indexer["Independent chain observations and finality"]
    Indexer --> Orchestrator
    AuthLedger --> Outbox["Durable outbox relay"]
    Outbox --> Consumers["Core / notifications / audit after commit"]
    Chains --> Reconcile["Independent reserve reconciliation"]
    AuthLedger --> Reconcile
    Reconcile --> Stop["Circuit breaker / approved incident workflow"]
    Stop -. "Deny if unhealthy" .-> Orchestrator
```

This diagram proposes responsibilities, not specific implementation or deployment topology. OENEXA Core collaboration is essential: decide the single source of ledger truth, contract boundaries and who owns reserves and liability reconciliation. Prefer a single authoritative journal to dual-writing competing balances. Production also needs independently administered credentials, failover, disaster recovery and observed controls. Keep the candidate testnet isolation until reviewed intentionally.

[Continue to the wallet's basic logic](03-wallet-logic.md).
