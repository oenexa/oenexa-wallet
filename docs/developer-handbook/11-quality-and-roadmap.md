# 11 — Is OENEXA the best wallet? Quality review and production roadmap

[Handbook index](README.md) · [Previous: validation](10-validation-and-operations.md) · [Next: design decisions](12-design-decisions.md)

## Honest assessment

It is **a materially stronger technical foundation than the original prototype**: revised accounting, fail-closed HTTP, genuine signature verification and a narrow isolated durable testnet design are meaningful improvements. It is not currently an objectively “best wallet,” not a production custodial system, not an independently proven quantum-safe wallet and not comparable as a launched product to mature audited custody systems. There is no benchmark against competing products, real customer operation, complete custody proof or independently tested live settlement.

For a custodial wallet, correctness/security, recoverability, verified custody, usable customer experience, availability, regulatory readiness and measurable operational controls matter more than number of features.

| Dimension | Evidence today | What “excellent” would require |
| --- | --- | --- |
| Accounting correctness | Exact prototype per-asset journal; separate testnet DB with constraints and concurrency tests | Single authoritative financial ledger, durable native-unit multiasset model, audited reconciliation, load and recovery evidence |
| Authorization / custody | Independent ML-DSA approvals, local native signing verification, external signer contract | Genuine attested hardware and independently administered threshold signing where required, enforced provider policy, key lifecycle/recovery |
| Quantum readiness | Native ML-DSA-65 and hybrid ML-KEM-768 testnet adapters; local tests | Live chain interoperability, cryptographic agility and PQ service authentication migration, independent cryptography/custody review |
| Blockchain correctness | Two-node evidence validation with test fixtures; native ONXC only | Truly independent authenticated nodes/validators, live finality and receipt checks, reorg/fee/recovery/sweep and liquidity process |
| Customer safety and controls | HTTP fail-closed and models of withdrawal gate, fraud, escrow | Authenticated account ownership, step-up MFA, real policy/KYC/KYT, address controls, safe UX and independent testing |
| Durability/availability | PostgreSQL integration, one global write lock | Benchmarks, scaling design, multi-instance resilience, DB backup/PITR, restored balances, queue lag and recovery tests |
| Privacy and reserves | Simulated hash notes and Merkle liabilities | Actual reviewed privacy model if needed, lawful data lifecycle, independently evidenced assets and complete liabilities at consistent snapshot |
| Release assurance | Strict code checks and candidate CI success | Independent code/infra/custody/chain audit, penetration test, remediation and signed release approvals |

No arbitrary percentage or security score is assigned because the critical evidence is incomplete. A passing build is not permission to accept funds.

## Threats and mitigation review

| Threat / failure | Present mitigation | Remaining risk and recommendation |
| --- | --- | --- |
| Untrusted API requests fabricate deposits or withdrawals | Financial HTTP disabled; candidate controlled operator | Real IAM/tenant and policy gateway not built; avoid exposing persistence helpers |
| Rounding or double spending | BigInt, balanced postings, funded holds, advisory lock and constraints in candidate | Semantic audit, per-network precision, account-level concurrency and authoritative ledger ownership still needed |
| Replay or changed transaction | Unique operation/reference/hash/nonce, exact approvals, persisted bytes | Chain ID reuse, nonce changes, failed receipt/replacement and reorg recovery must be verified |
| False chain evidence | Authenticated dual RPC, pinned chain and genesis, canonical evidence checks | Colluding or non-independent peers, compromised credentials, shifted chain/finality semantics |
| Stolen signer or operator credentials | External key contract, separate approvers, transport authentication | Signer must enforce key policy independently; actual non-exportability/threshold scheme unverified; separate service access and attestation |
| Future quantum attacker | Standard PQ signature and hybrid key establishment | Classical certificate/other chain authentication, crypto-agility, implementation side channels, independent validation |
| DB/operator corruption | Restricted runtime role, immutable journals, constraints | App insert privileges and administrators remain trusted; external immutable evidence, alerts and independent reconciliation |
| Crash/timeout | Atomic internal commits, signed bytes persisted before broadcast, hold retained | Lack of safe automatic void/reversal can strand holds; design approved compensation and recovery |
| Insolvency or liquidity mismatch | Accounting separation and simulated reconciliation/PoR | Reserve signer may be unfunded despite other deposit addresses; independently verify assets, liabilities, sweeps and liquidity |
| Supply chain/infrastructure | npm lock, audit, CI; Kustomize verification | Pin actions, mandatory scan gates, dependency review, SBOM, signed images, deployment controls, restore/DR and external audit |

## Six agreed upgrade workstreams and acceptance gates

The user requested six real cryptocurrency capabilities. The table maps them to source implementation and acceptance evidence. An item is not complete simply because its integration boundary is coded.

| Workstream | Completed engineering | Required next result |
| --- | --- | --- |
| Persistent PostgreSQL financial ledger | Dedicated testnet schema, immutable journal/postings, exact holds and three DB tests | Decide OENEXA Core vs wallet authoritative ownership; reviewed durable production schema, verified migration, per-asset reconciliation, compensation, scale, restore and role review |
| Genuine MPC and hardware-backed key custody | External ML-DSA signer adapter and independent approvals | Verify actual existing KMS/HSM endpoint, hardware-backed non-exportable keys and audited supported genuine threshold ML-DSA signing if required; independently controlled participants and recovery evidence |
| ML-KEM secure communications | Real local X25519MLKEM768 TLS test | Test actual authenticated remote peers and no downgrade, independent service credentials, certificate rotation and PQ authentication migration |
| Quantum-resistant ONXC authorization | Pinned native codec, locally verified ML-DSA signatures | Actual deployed testnet interoperability, negative tests, nonce/fee/replay/fork behavior, validator/crypto review |
| Authenticated deposits/withdrawals | Isolated testnet operator workflow, exact chain evidence and durable holds | Genuine testnet deposit/withdraw/external evidence; reorg/failed/rejected handling and sweeps; production IAM/risk and policy integration |
| Independent audit/testnet validation | Local tests and CI only | Independent qualified reviewers, end-to-end live testnet evidence, fix findings, incident/recovery tests and documented approvals |

## Recommended sequenced implementation plan (proposed)

```mermaid
flowchart TD
    A["Stage A: confirm chain and custody provider contracts"] --> B["Stage B: isolated authorized testnet lifecycle"]
    B --> C["Stage C: authoritative ledger ownership and reserve reconciliation"]
    C --> D["Stage D: custody policy, recovery, key ceremony and customer IAM"]
    D --> E["Stage E: recovery, security, scale and operations hardening"]
    E --> F["Stage F: independent crypto, custody, ledger and infrastructure audit"]
    F --> G{"All release gates proven?"}
    G -->|No| H["Keep live readiness false; fix findings"]
    H --> E
    G -->|Yes| I["Separately approved capped rollout and continuous monitoring"]
```

**A — establish evidence before integration.** Obtain authorized independent testnet RPC URLs, chain ID and verified genesis; existing authorized OENEXA KMS/HSM URL, supported signing contract and nonsecret key identifiers/public keys. Actual credentials must be provisioned securely outside documentation/chat. Obtain provider-supported hardware/MPC evidence rather than building a homegrown threshold scheme.

**B — run candidate on isolated testnet.** Prove exact native format accepted, verified deposit, idempotency/restart, complete prepare/sign/broadcast/settlement, adverse outcomes and independent custody/chain logs. Keep branch draft until reviewed. Do not use real funds.

**C — design durable financial authority.** Decide whether OENEXA Core or wallet owns journals; specify conservation, owner mapping, external immutable evidence, native units, reconciliation and recovery. No importing demo balances. Review operational schema and performance.

**D — harden identity and custody.** Bind user, tenant, network, recipient, fees, nonce and approvals; role separation, action-bound MFA, secure whitelist, genuine provider policy enforcement and hardware/threshold key ceremonies. Compliance/finance/custody teams decide jurisdiction controls and policy limits.

**E — engineer reliable operations.** Implement independently approved recovery/compensation for unknown/reverted/reorg, nonce and liquidity manager, sweeps and actual reserve reconciler, durable outbox relay, alerting, failover, backup/PITR restore, fuzz/property tests and load tests. Capture evidence and define service-level objectives measured under test load.

**F — independent release review.** Independent application, financial, custody, cryptography and blockchain reviewers validate deployed configuration and workflows; resolve high/critical findings, review lower ones, provide signed acceptance and incident drill results. Protect branch and require checks, image provenance and change reviews.

**G — launch only with authorization.** Separate explicit production deployment plan, limited rollout, emergency stop and independently reviewed reserve/custody evidence. Keep productionReady and quantumSafe false until claims have specific supported scope and approvals. Do not equate opening an HTTP route with launch readiness.

### Definition of done for real money

Every financial feature has a source of authenticated evidence, exact audited accounting, independently authorized native execution, durable idempotency and recovery, validated provider custody, observable incident handling, operational test and reviewed contracts, plus independently signed release acceptance. Customer money is never a testing resource.

[Continue to design decisions](12-design-decisions.md).
