# OENEXA Wallet — developer handbook

**A source-based technical handbook for future contributors, reviewers, and operators.** Updated 28 December 2026.

This handbook explains how the project began, why its architecture changed, how money and custody are modelled, how the code works, and how to continue development safely. It is not a production certificate, a claim of solvency, or an instruction to enable real customer funds.

> **Current verdict:** a hardened custodial-wallet prototype on `main`, plus a separate isolated ONXC testnet implementation in an open draft PR. Neither is approved for mainnet or real customer assets. End-to-end quantum resistance has not been demonstrated.

## Read the correct version

| Label used throughout | Source snapshot | Verified state at writing |
| --- | --- | --- |
| **Original** | [Reviewed original main](https://github.com/oenexa/oenexa-wallet/tree/f58cd0dd3dced352bfb896ffc20f7e62a1ea9bee) | Historical, not recommended for deployment |
| **Merged prototype** | [PR #1 merge](https://github.com/oenexa/oenexa-wallet/tree/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9) | Merged; fail-closed HTTP, in-memory simulation |
| **Testnet candidate** | [PR #2 head](https://github.com/oenexa/oenexa-wallet/tree/2a4001e0bbb90f619b6f9786002bb5fc03016458) | Open draft; durable ONXC testnet operator workflow, not deployed |
| **Target** | Design directions in this handbook | Proposed; not implemented or independently verified unless explicitly stated |

All candidate-specific source links use the exact candidate commit. They may point to files absent from main; do not assume their presence in the main branch. The candidate contains all merged prototype components. Historical facts and future recommendations are labelled separately. The local source used for the handbook was checked against all 75 tracked blob hashes in the candidate Git tree.

## Reading path

| Chapter | Developer question |
| --- | --- |
| [01 — Development history](01-development-history.md) | Where did the project start? What changed, when and why? |
| [02 — Architecture and logical diagrams](02-architecture.md) | What runs inside the wallet and what sits across a trust boundary? |
| [03 — Fundamental wallet logic](03-wallet-logic.md) | What are accounts, addresses, balances, holds, network transactions and lifecycle states? |
| [04 — Financial ledger and PostgreSQL](04-ledger-and-database.md) | How is money represented, posted, persisted and protected from races? |
| [05 — Deposit lifecycle](05-deposits.md) | How do assets arrive and become credited, and how are duplicates prevented? |
| [06 — Withdrawal lifecycle](06-withdrawals.md) | How do authorization, signing, broadcast, settlement and recovery work? |
| [07 — Cryptography and custody](07-cryptography-and-custody.md) | What is really post-quantum today? Is there actual MPC/HSM? |
| [08 — Supporting modules](08-supporting-modules.md) | How do escrow, risk, travel rule, events, reserves, dashboard and registry work? |
| [09 — Developer setup and extension](09-developer-workflow.md) | How do I read, run, test and extend the code without compromising boundaries? |
| [10 — Evidence, tests and operations](10-validation-and-operations.md) | What has been tested? How should operators validate the isolated testnet? |
| [11 — Quality assessment and roadmap](11-quality-and-roadmap.md) | Is this the best wallet? What are the remaining engineering and release gates? |
| [12 — Design decisions and glossary](12-design-decisions.md) | What trade-offs were made and what should future maintainers preserve? |

## One-minute mental model

```mermaid
flowchart LR
    Client["API client"] --> HTTP["Merged prototype HTTP"]
    HTTP --> Status["Health, security status, static registry"]
    HTTP --> Demo["Local-only sample dashboard"]
    HTTP -. "Financial operations denied" .-> Disabled["503"]
    Operator["Authorized testnet operator"] --> CLI["Candidate CLI"]
    CLI --> Settlement["Settlement orchestration"]
    Settlement --> DB["Dedicated PostgreSQL journal"]
    Settlement --> Custody["External signer contract"]
    Settlement --> RPC["Two authenticated ONXC testnet RPC nodes"]
    Custody -. "Provider evidence pending" .-> Keys["Testnet keys"]
```

The left track is a simulation, not an earlier stage of the same ledger. The right track is an isolated testnet workflow. **No live financial HTTP route connects the two.** A balance is a derived accounting liability, not a blockchain balance or evidence of independently controlled reserves.

## Follow-up milestones (29 December 2026)

The historical source snapshots above are retained as originally reviewed.
[Wallet PR #2](https://github.com/oenexa/oenexa-wallet/pull/2) has since merged,
including the isolated compiled CLI lifecycle test. Its verified checkpoint
was 70 unit/security plus 4 disposable PostgreSQL integration tests, with
[five CI jobs successful](https://github.com/oenexa/oenexa-wallet/actions/runs/52404140679).
Live custody, actual testnet nodes and independent audits remain unverified.
The [live testnet execution checklist](../LIVE_TESTNET_TODO.md) records new
interoperability work and next milestones; use the [current operator
runbook](../TESTNET_VALIDATION.md) for updated commands and validation gates.

## Maintenance rules

- Update chapter/source links when altering a contract, data model, threat assumption, migration or state transition; add tests proving the corresponding invariant.
- Never store private keys, client certificates' private material, scoped bearer tokens, connection secrets, approval private keys, customer identifiers or sensitive transaction evidence in this public repository.
- Keep production readiness false until the independent release gates are satisfied. Green tests are evidence of tested code, not independent review.
- Keep the history immutable: document later changes as a new decision or source snapshot, not by rewriting what happened in earlier commits.
- Related source documents: [merged architecture](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/docs/ARCHITECTURE.md), [security review](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/docs/SECURITY_REVIEW.md), [candidate operator runbook](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/docs/TESTNET_VALIDATION.md).
