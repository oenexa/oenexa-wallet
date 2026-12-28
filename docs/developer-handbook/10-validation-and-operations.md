# 10 — Validation, testnet operations and evidence

[Handbook index](README.md) · [Previous: onboarding](09-developer-workflow.md) · [Next: quality and roadmap](11-quality-and-roadmap.md)

## What was actually verified

As recorded during the 28 December 2026 engineering work:

- Merged hardening: 65 tests across eight ordinary suites, successful typecheck/build.
- Candidate: 70 unit/security tests across ten ordinary suites + 3 actual local PostgreSQL 17 tests (73), successful typecheck/build; initially verified with Node 24.24.0 and Vitest 5.1.2. npm audit reported zero known vulnerabilities at the time (not a guarantee of no defects).
- [Candidate GitHub Actions run #16, ID 52397366869](https://github.com/oenexa/oenexa-wallet/actions/runs/52397366869), head 2a4001e..., completed successfully. Jobs reported success: unit/integration suite, PostgreSQL 17 financial integrity, lint/schema validation, GitOps Kustomize verification, security scan. Schema validation only checks existence, and Trivy is continue-on-error; green CI does not establish that all vulnerabilities or schema problems were cleared.

### Coverage map

| Source test(s) | Evidence | Limitation |
| --- | --- | --- |
| [wallet.test.ts](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/tests/wallet.test.ts), doubleEntryLedger.test.ts | Prototype account and ledger validation, double-entry invariant | In-memory balances, no customer funds |
| custody.test.ts, securityRegression.test.ts | Signature verification, false-success controls, fail-closed behavior | Ephemeral software keys, not provider hardware |
| workflowUpgrades.test.ts, fraudAndTravelRule.test.ts, outboxRelayer.test.ts, digitalAssetRegistry.test.ts | Modelled workflow, risk, metadata and event contracts | No real provider/broker/fiat network |
| [onxcTestnet.test.ts](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/tests/onxcTestnet.test.ts) | Actual ephemeral ML-DSA-65 signatures, native encoding, signer challenge, role approvals, RPC rejection/acceptance cases | RPC fixtures and software keys; not real validators |
| [hybridTransport.test.ts](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/tests/hybridTransport.test.ts) | Real loopback TLS 1.3, hybrid group, mTLS and token, classical-only rejection | Local ephemeral certificates, not deployed peer guarantees |
| [postgres/ledger.test.ts](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/tests/postgres/ledger.test.ts) | Actual PostgreSQL: idempotency, exact > safe integer, reopen pool, competing holds, settle once, DB imbalance/negative balance/mutation guards | Controlled evidence/approval fixtures call trusted persistence methods directly; not full external workflow |
| [CI workflow](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/.github/workflows/ci-pipeline.yml) | Node 24 strict test/build, disposable PostgreSQL 17, Kustomize, scan | No deployment attestation, external audit, performance test or independent penetration test |

## Safe test pyramid

1. Pure tests: canonical amounts, exact codec byte lengths and hashing, address derivation, invalid ranges, role and expiry changes, deterministic intent comparison.
2. Domain tests: journals per asset, funds conservation, transition guards, ownership, idempotency and snapshots.
3. Adapters: invalid TLS/cert, JSON shape and response ID, wrong chain/genesis, bad signature, mismatched receipt, node disagreement; use fixtures with documented trust limitations.
4. Real disposable DB: competing writers, crash/restart, rollback/deferred triggers, direct mutation denial, roles, schema migration. No real money.
5. Authorized isolated testnet: genuine endpoints, actual signed native transfer accepted by deployed release, receipt evidence, actual custody provider, reconciliation and restart. **Not performed yet.**
6. Independent security audit, incident exercises, load/capacity, disaster recovery and approved staged deployment. **Not performed yet.**

To run the candidate PostgreSQL integration, first provision a fresh local disposable PostgreSQL 17 instance. The existing [provision script](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/scripts/provision-test-postgres.mjs) accepts only an explicit disposable flag and 127.0.0.1 admin URL to /postgres, creates fresh roles/database, applies migration and grants, runs npm run test:postgres with restricted app login. It fails if objects exist; it does not reset them. Use a securely provided ephemeral URL environment variable; do not point to any shared or customer database.

```bash
# With WALLET_PG_TEST_ADMIN_URL already supplied securely for a fresh local disposable server:
WALLET_DISPOSABLE_DB=true node scripts/provision-test-postgres.mjs
```

## Actual authorized testnet prerequisites (pending)

The [candidate operator runbook](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/docs/TESTNET_VALIDATION.md) is authoritative for exact environment names and commands. No real endpoint, credential, custody proof or live transaction ID was provided at the time of writing. Keep broadcast flag disabled until actual authorized testnet-only validation.

| Requirement | Configuration and verification |
| --- | --- |
| Network | Two authorized independently operated ONXC HTTPS endpoints, reviewed chain ID 2 and authentic genesis hash independently verified; configure confirmation threshold 2–10000 (minimum, not a guarantee of finality) |
| Transport | Separate RPC A, RPC B and KMS CA/cert/key/token files, scoped to testnet; verify peer enforcement and negotiated hybrid group, safe rotation and revocation |
| DB | Dedicated oenexa_wallet_testnet, separate owner/migration login and runtime member of wallet_testnet_app, restricted privileges and CA TLS; local plaintext only explicit disposable loopback |
| Signer | Existing OENEXA KMS/HSM if provisioned, dedicated reserve and deposit key IDs and raw public keys; prove native signing compatibility and actual custody provenance |
| Policy | Independent risk/treasury ML-DSA-65 SPKI public keys and reviewed amount/fee nano caps; approval generator outside wallet; no approval private keys in wallet |
| Funds | Faucet/testnet assets only; separately fund the configured reserve signer. Verify independently rather than inferring liquidity from user ledger |
| Safety | ONXC_TESTNET_ENABLED true only in isolated operator environment, ONXC_TESTNET_BROADCAST_ENABLED unset by default, secure secret storage, separate operators and logs |

The HTTP runtime does not read these settings to enable live operations. The testnet CLI is a separate process requiring setup for all commands except the reduced read-only network check.

### Ordered testnet exercise, not executed

1. `npm run testnet -- check-network` — verify pinned chain and genesis on both authenticated hosts.
2. `npm run testnet -- register OWNER_ID DEPOSIT_KMS_KEY_URI DEPOSIT_PUBLIC_KEY_FILE` — prove key control and address registration. Use approved test-only identities.
3. Send a small faucet/testnet deposit and wait for actual configured finality. `npm run testnet -- verify-deposit TX_HASH DEPOSIT_ADDRESS` — verify recipient/amount from both nodes and create unique journal.
4. `npm run testnet -- balance OWNER_ID` — compare exact amount with canonical evidence. Repeat deposit observation and restart process to prove no duplicate.
5. Risk and treasury independently prepare exact approval JSON per `testnetApprovals.ts`; `npm run testnet -- prepare APPROVAL_JSON_FILE` holds amount + fee; `npm run testnet -- sign APPROVAL_JSON_FILE` stores native signed bytes after verification.
6. Only with explicit authorized testnet assets, independently verified address, policy limits, actual testnet endpoint and broadcast flag: `npm run testnet -- broadcast OPERATION_UUID`; `npm run testnet -- settle OPERATION_UUID` verifies exact finalized receipt. Use stored hash for a lost response; never create a new transaction blindly. Disable broadcast flag.
7. Read balance and journal, reconcile actual reserve and deposit addresses independently, record provider audit evidence and transaction/block IDs in controlled evidence store. Test failures and restarts at each state and document unresolved operations.

### Operational readiness

The prototype container/manifest can be built but readiness 503 is intentional; a rollout failing production readiness is correct behavior, not a signal to bypass checks. Monitoring templates do not demonstrate deployed telemetry. A future operator should alert on conflicting RPCs, chain evidence inconsistencies, balance/reserve mismatch, aged holds, outbox lag, failed certificate or signature checks, signer anomalies, DB recovery failures and rejected operations. Store sensitive details only in restricted systems. Fail closed, preserve evidence and escalate to independent finance/custody/security incident owners; never change postings directly.

[Continue to assessment and roadmap](11-quality-and-roadmap.md).
