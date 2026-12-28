# OENEXA Wallet architecture

Status: prototype; live financial operations disabled. No production security certification.

```mermaid
flowchart TD
    Client["API client"] --> HTTP["Fail-closed HTTP boundary"]
    HTTP --> Status["Health / security status / asset registry"]
    HTTP --> Demo["Local-only sample dashboard"]
    Main["Composition root"] --> Ledger["Shared double-entry ledger (memory)"]
    Main --> Wallet["Wallet facade"]
    Main --> Tx["Transaction workflow"]
    Main --> Escrow["P2P escrow"]
    Wallet --> Ledger
    Tx --> Ledger
    Escrow --> Ledger
    Main --> Custody["Custody approval prototype"]
    Custody --> PQ["ML-DSA-65 external public key verifier"]
    Ledger -. required .-> DB["Durable transactional datastore (not implemented)"]
    Custody -. required .-> Chain["Real custody signer and verified chain adapters (not implemented)"]
```

## Boundaries and invariants

- The HTTP layer is separate from application composition and library exports. Untrusted callers cannot supply user IDs, confirmations, prices, signatures or fake approval codes to execute financial actions.
- All composed wallet, transaction and escrow services use one in-memory ledger. Amounts are strict decimal strings, represented internally as BigInt at the existing 8-decimal contract; this is **not** per-network native precision. Numeric balance methods are display-only and reject values beyond the safe range.
- Journals balance exactly per asset; client available and held liabilities cannot go negative. Posting snapshots are returned as copies; idempotency conflicts fail rather than silently accepting a different transaction. The state machine reserves amount plus fee and rejects completion before confirmations reach the required count. Chain observations are still trusted simulation inputs, not verified evidence.
- Approval verification requires distinct configured ML-DSA-65 public keys, valid external signatures, unique roles, a versioned intent, and a time window. A quorum is policy approval only, not a threshold cryptographic signature, nor a broadcast operation.
- Default runtime has no approval keys, no live custody, and no wallet readiness. Local simulation is opt-in and does not expose mutating routes. The production container uses Node 24 and port 8089; readiness remains 503 intentionally.
- No wildcard CORS and no request-body-driven financial route. No external authentication or storage implementation is implied.

## Compatibility and migration

The old wallet exposed inaccurate and unauthenticated operations. Dashboard and transaction clients will receive 503 unless specifically documented as a local demo route. The asset registry remains reachable. The index is now a side-effect-free module; use `npm start` or `node dist/main.js` to run a process. Balance strings now use 8 decimals; simulated addresses start with `demo_`; old fake signing APIs cannot produce a transaction hash. The legacy direct withdraw and deposit methods model in-memory bookkeeping only; no external event publication may be connected without a real transactional outbox and verified settlement. The two protected client account codes (2101 available, 2102 held) are included in liabilities. Existing numeric convenience methods are retained only for display. Legacy address or fake signature data cannot be migrated into real keys or on-chain custody.

Required next stage: establish trusted identity and step-up authorization; design asset/network native units, accounts and unique chain event IDs; implement a durable transactional ledger with locks and an outbox; independently validated chain finality and reorg handling; a real KMS/HSM/custody provider; audit and release gates.

See [Security review](SECURITY_REVIEW.md) for all production blockers.

## Isolated ONXC testnet

The operator-only testnet workflow uses separate PostgreSQL persistence, authenticated RPC and a remote signing adapter. It does not replace the simulation or enable HTTP money operations. See [testnet runbook](TESTNET_VALIDATION.md) for trust boundaries, migration and release gates.
