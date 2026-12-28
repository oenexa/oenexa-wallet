# 01 — From initial development to current architecture

[Handbook index](README.md) · [Next: architecture](02-architecture.md)

## Product definition

OENEXA Wallet is a TypeScript backend service modelling institutional custody and internal financial accounting. It is not a browser extension, mobile seed-phrase wallet or blockchain consensus engine. The intended user experience is custody-backed balances, deposits, withdrawals, asset discovery and supporting risk/escrow services. The blockchain owns settlement; the service records what it owes and controls. The eventual custody key ownership, user identity integration and relationship to OENEXA Core's ledger must be formally agreed before handling funds.

The repository history records features as they were introduced. Commit titles express developer intent, not independent confirmation that the corresponding security capability was implemented. The following chronology is reconstructed from the actual Git history up to the reviewed original main.

## Historical implementation timeline

| Date (UTC) | Commit | Recorded development |
| --- | --- | --- |
| 2026-11-14 | [8c69f37](https://github.com/oenexa/oenexa-wallet/commit/8c69f37562137921ebdaba3efa642d6dde4bf12f) | Initialized sovereign custody/ledger wallet with bookkeeping, multi-asset and proposed shielded notes |
| 2026-11-15 | [4adc9f0](https://github.com/oenexa/oenexa-wallet/commit/4adc9f0f241d57376aed5226ec4b0e9e2b24008c) | Repository governance and enterprise template |
| 2026-11-15 | [caae0e1](https://github.com/oenexa/oenexa-wallet/commit/caae0e12fcecb7ff5538648aecd901c14167102a) | OpenAPI, event catalogue, CI and Kustomize contracts |
| 2026-11-16 | [5968c3a](https://github.com/oenexa/oenexa-wallet/commit/5968c3acab8ff1dff65e7cff68ca0533489e6992) | Standalone HTTP service, Docker Compose, package decoupling |
| 2026-11-21 | [a37d387](https://github.com/oenexa/oenexa-wallet/commit/a37d3874bc738d219ac1434fc57c91479cad7003) | Vault model, deposit listener and Merkle reserve model |
| 2026-11-21 | [929026a](https://github.com/oenexa/oenexa-wallet/commit/929026ac9607a662ee174834700cc09332ac1b89) | Input validation, deposit/withdraw/reorg/attestation changes and CORS |
| 2026-11-23 | [e287157](https://github.com/oenexa/oenexa-wallet/commit/e287157a063ed3e366fc5d0276d63c52d4c9148b) | Double-entry ledger, reconciliation, travel rule and fraud guard |
| 2026-11-23 | [0e0c436](https://github.com/oenexa/oenexa-wallet/commit/0e0c436584e91a7fc7ceddc34d0e024e468028fa) | In-memory event outbox relayer |
| 2026-11-24 | [a7a9b3f](https://github.com/oenexa/oenexa-wallet/commit/a7a9b3f050a17ff64f98ab529919c4dea601829d) | Transaction state machine, dashboard, escrow and withdrawal gates |
| 2026-11-24 | [a4958b0](https://github.com/oenexa/oenexa-wallet/commit/a4958b042700545fd3b17adfb6e16756aad9ee85) | Institutional and international asset registry |
| 2026-11-24 | [43ad0df](https://github.com/oenexa/oenexa-wallet/commit/43ad0dfa4a22ea8e49f913335999bcb8737d4068) | Registry, dashboard and withdrawal gate HTTP APIs mounted |
| 2026-12-15 | [9df9a1f](https://github.com/oenexa/oenexa-wallet/commit/9df9a1f8f789d5e8e541ac67070243e95a9d5b39) | Architecture diagram documentation repair |
| 2026-12-21 | [a712625](https://github.com/oenexa/oenexa-wallet/commit/a7126253b6ea963040d2e4b9c9c029b6ba5c0312), [f58cd0d](https://github.com/oenexa/oenexa-wallet/commit/f58cd0dd3dced352bfb896ffc20f7e62a1ea9bee) | Documentation reorganization; original reviewed source |

## Why the first design needed restructuring

The original service had useful domain concepts and service boundaries, but its source did not support claims of production custody, hardware-backed security or quantum-safe money. A security-themed class name is not a security guarantee.

| Original problem | Why it mattered | PR #1 design response |
| --- | --- | --- |
| Unauthenticated user-specific routes, transaction inputs and permissive CORS | An untrusted caller could cross the money/identity boundary | Separate process, HTTP and application composition; deny financial requests |
| Float arithmetic and duplicated balance state | Rounding, overdrafts and inconsistent liabilities | Strict decimal strings, BigInt, shared double-entry ledger |
| Fake custody addresses, hardcoded seed and fake signed transaction IDs | Not on-chain ownership or meaningful cryptography | Explicit non-depositable demo identifiers; real external ML-DSA approval verification; remove pretend broadcasting |
| Unfunded holds, omitted fees and loose transitions | More than one operation could spend the same money | Funded reservation and explicit transition guards including fees |
| Caller-supplied chain observations | No trusted proof of settlement | Keep as simulation, do not expose as financial API |
| Fake reserve and travel-rule signatures | Misleading attestation and compliance appearance | Remove fabricated signatures; label proof and compliance as unverified |
| CI ignored some failures | Tests could fail without stopping the pipeline | Node 24 runtime and strict install/typecheck/test/build/audit steps |

Detailed source evidence: [original security review](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/docs/SECURITY_REVIEW.md) and [PR #1](https://github.com/oenexa/oenexa-wallet/pull/1).

## 28 December 2026 — the two actual engineering stages

**Stage 1: baseline hardening (merged).** PR #1, source head `6bd292cd662d245f2c8364c2e226ae946e235373`, merge `b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9`. We preserved modelled services, created a single ledger composition root, made import side-effect free, checked amounts exactly, guarded state transitions, and aligned runtime and tests to native ML-DSA-65. Real custody and the public money API stayed disabled.

**Stage 2: isolated durable ONXC testnet candidate (draft).** [PR #2](https://github.com/oenexa/oenexa-wallet/pull/2), head `2a4001e0bbb90f619b6f9786002bb5fc03016458`, adds a separate seven-table PostgreSQL ledger, authenticated dual RPC, native ONXC signed transfer codec, role-bound approvals, external KMS contract, hybrid TLS and an explicitly gated operator workflow. This is 27 changed files with 1,387 additions and 5 deletions. The existing memory ledger is not migrated or replaced.

The previous verification ran 65 tests for Stage 1 and 70 ordinary + 3 actual local PostgreSQL integration tests for Stage 2; typecheck/build passed, and [candidate GitHub CI run #16](https://github.com/oenexa/oenexa-wallet/actions/runs/52397366869) succeeded. Test fixtures and loopback TLS are not live ONXC validation. Genuine MPC/HSM attestation and independent audit have not occurred.

```mermaid
flowchart TD
    Init["Initial wallet and custody models"] --> Services["HTTP, ledger, escrow, risk, registry"]
    Services --> Review["Source review: unsafe simulation and financial assumptions"]
    Review --> Hardening["PR 1: exact accounting, fail-closed runtime, real approval verification"]
    Hardening --> Main["Merged prototype — no customer funds"]
    Hardening --> Candidate["PR 2: separate testnet DB, signer, RPC, operator CLI"]
    Candidate --> Tests["Local crypto, TLS and PostgreSQL; CI passed"]
    Tests --> Pending["Draft: real endpoint and custody evidence, settlement, audit pending"]
    Pending -. "Future, separately approved" .-> Production["Production architecture and rollout"]
```

## How to repeat the engineering process

This is a recommended process for future features, not a claim that every earlier phase followed a formal design review.

1. State the product goal, financial asset, network, custody model, actors and ownership of the authoritative ledger.
2. Model the trust boundary and threat scenarios before opening an endpoint. Specify which evidence is externally verified and which inputs are untrusted.
3. Define exact units, the chart of accounts, journal invariants, operation IDs and legal transitions before creating handlers.
4. Implement a pure domain/codec layer with validation, then orchestration, then persistence/external adapters with explicit interfaces.
5. Put irreversible external effects behind independent authorization and durable operation state. Never let a user-facing route call a low-level financial write helper directly.
6. Write positive, negative, concurrency, restart and uncertain-outcome tests. Record the snapshot and environment actually tested.
7. Deploy only the narrow isolated testnet integration until independent evidence and all production acceptance gates are signed off.
8. Update documentation and API/event contracts, review as a PR, verify required checks, and use an explicit controlled rollout.

[Continue to architecture](02-architecture.md).
