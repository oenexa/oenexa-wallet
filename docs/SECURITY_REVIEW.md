# Security and post-quantum readiness review

Review scope: source snapshot `f58cd0dd3dced352bfb896ffc20f7e62a1ea9bee` (main) and the hardening changes in this branch. Other OENEXA repositories, deployed infrastructure, databases, secrets, blockchain consensus and actual assets were not examined. This is a source review and local regression test, not a penetration test, independent security audit or compliance certification.

## Verdict

**The original wallet is not quantum-safe, and the proposed branch remains not production-ready or end-to-end quantum-safe.** The branch adds real post-quantum *internal approval verification* while explicitly disabling unverified live-money operations. Bitcoin/Ethereum native account authorization is classical elliptic-curve crypto; ONXC consensus and signature validation are unverified. Standardized ML-DSA (FIPS 204) resists known quantum attacks in its intended use. ML-KEM (FIPS 203) establishes shared secrets and cannot replace a transaction signature. A hash labeled ML-KEM or a hash of a fake transaction cannot establish quantum resistance.

## Source findings and remediation

| Severity | Component / original finding | This branch / remaining exposure |
|---|---|---|
| Critical | MpcVaultService: hardcoded HMAC seed used as fake BIP addresses, pseudo PQ hash binding, role strings produce fake signed hash | Removed seed, fake binding and fake transaction hash; non-depositable demo identifiers; independent ML-DSA-65 signature verification, 2-of-3 role approvals, time window and replay protection. Real MPC, key lifecycle, trusted USD valuation, velocity controls and chain-specific signer still missing |
| Critical | index.ts: unauthenticated dashboard user selector and transaction/withdrawal POSTs, permissive CORS; trusted user input | Read-only fail-closed HTTP boundary; local dashboard only, no live readiness or financial mutation. Identity gateway integration still required |
| Critical | DoubleEntryLedgerService: parseFloat, tolerance, negative liabilities masked, locked liabilities omitted, mutable returns | Exact 8-decimal BigInt, strict finite decimal strings, per-asset balancing, available/locked checks, snapshots, conflicting idempotency rejection |
| Critical | TransactionStateMachine / P2pEscrow: unfunded holds; failure after cancel; settlement without confirmation and fee holds omitted | Shared ledger checks, funded holds incl. fees, terminal transition guards, confirmation threshold, same-instance chain replay guard, escrow snapshots. No real admission, chain proof, durable transaction atomicity, TTL processing or reorg settlement |
| Critical | WalletService: separate floating ledger and random 0x address; "quantum note" lacks backing or proof | Shared ledger, non-depositable address, strict amounts, duplicate deposit handling; hash-only note demo explicitly marked simulated. No ZK proof, spend, mint or value |
| Critical | ProofOfReservesService: public HMAC secret called ECDSA auditor signature; proof did not recompute leaf or anchor root | Removed fake signature; marked attestation unverified; recompute leaf and compare to trusted root. No auditor signature, reserve ownership proof, completeness/snapshot consistency or solvency proof |
| High | WithdrawalGateService: any nonempty MFA string accepted, unknown profile defaulted to approved tier, cross-network whitelist, NaN and manual-review allowance | Default-deny trusted verifier interface, exact asset/network/address scope, invalid input denial, manual review not allowed. Durable address book, genuine MFA and atomic daily spend reservations still required |
| High | ReconciliationEngine: used liabilities instead of vault assets; arbitrary long reset string; withdrawals allowed without reconciliation | Vault asset totals, exact delta at current precision, default deny until observation, no fake reset authorization. External balance evidence and approval flow still missing |
| High | BlockchainDepositListener: malformed amounts, unsupported networks, mutable returned records | Strict positive amounts, chain/height/log checks and copies. Still a simulator; approved monitored-address checks, canonical node evidence, per-network event identities and durable reorg reversal need implementation |
| High | TravelRuleService: timestamp string claimed Ed25519 signature | Removed fake signature, marked message simulated. No real IVMS exchange, encrypted transport, jurisdiction-specific compliance or source validation |
| High | CI: tests explicitly ignored failures | Strict install, typecheck, tests and build; deployment runtime aligned to native crypto. Development-only Vitest/mocker/tinypool audit findings remediated by Vitest 5.1.2 upgrade; final npm audit reports zero known vulnerabilities. Image signing, protection rules, ongoing scans and infrastructure checks remain gates |
| High | All services: in-memory state, fabricated prices/KYC/balances, mock compliance | Runtime live-money routes disabled. Do not rely on demo data, restart persistence or legal compliance assumptions |

## Post-quantum design

- FIPS 204 ML-DSA-65: the branch uses Node 24/OpenSSL native verification (not hand-written crypto). The verifier takes three distinct trusted public keys; each signer signs the exact UTF-8 bytes from `approvalPayload(intent, role)` externally. It signs session/user/asset/amount/destination/tier/validity/role with a versioned domain. Every approval must be verified before quorum. No private keys are created or persisted by the service. In the default composited runtime keys are not configured. Unit tests generate ephemeral test-only keys. This is **not** FIPS module validation or distributed threshold signing.
- FIPS 203 ML-KEM: suitable for establishing shared encryption keys (not transaction authorization); no implementation or integration in this branch. Adopt an audited standard hybrid key-establishment protocol for service transport/backup encryption when supported; do not design a custom KEM protocol.
- AES-256-GCM: proposed vault-at-rest standard, with unique nonce per key, authenticated versioned metadata, rotation and KEK protection. Not yet implemented; no key vault exists in this repo.
- SHA-256 commitments: retain as explicit demo hashing; quantum search reduces security margin and these are neither Pedersen commitments nor shielded transactions. Future privacy protocol requires audited quantum-resistant proof/commitment construction and verified nullifier semantics.
- Bitcoin / Ethereum / classical networks: Shor-vulnerable original signature families under a sufficiently capable fault-tolerant quantum computer. Hashes or additional off-chain PQ signatures do not protect the on-chain spending key. Network-specific approved migration/recovery path required.
- ONXC: verify actual on-chain validator/signature rules, signature size/fees, address derivation, account upgrade and recovery before any quantum-resistance claim.

## Mandatory pre-production gates

1. **Identity + authorization:** verified authentication, tenant ownership, bound/replay-safe step-up MFA, KYC source, validated recipients from trusted address book, trusted prices, atomic rate and daily limits; integration tests.
2. **Ledger persistence:** relational ACID journal/postings and outbox with immutable append-only records, unique request/chain-event constraints, asset and network-specific decimal scales, row/serializable locking, migrations, multi-instance and crash recovery tests. Eliminate independent credit paths and enforce ledger invariants at DB boundary. Verify fees, taxes, and available/locked/settled balances.
3. **Custody:** trusted audited KMS/HSM/MPC provider with chain-native address derivation and signing; segregated roles; audited key ceremony/backup/recovery; independent approval keys and rotation registry; binding to chain ID and exact unsigned transaction; enforce timelocks, amounts, velocity and reconciliation. Never use placeholders as deposit addresses.
4. **Chain adapter:** authenticated RPC/indexers, known asset contracts, native units, canonical finality and reorg recovery, exact event identity (network/hash/output/log index), persisted settlement and reconciled balance. Implement chain-supported PQ account authorization/migration before claiming quantum safety.
5. **Proof/privacy/compliance:** independent auditor signed roots and reserves verified at consistent snapshot; audited proof protocol; jurisdiction-specific compliance and verified third-party providers; fail closed on unavailable providers.
6. **Release controls:** protected main, required tests, dependency and infrastructure scanning, signed images, external review, fuzzing, testnet end-to-end scenarios, recovery drills and staged rollout. Production readiness should remain false until these gates pass.

## Standards references

- NIST FIPS 203: https://csrc.nist.gov/pubs/fips/203/final
- NIST FIPS 204: https://csrc.nist.gov/pubs/fips/204/final
- NIST FIPS 205: https://csrc.nist.gov/pubs/fips/205/final
- NIST migration: https://csrc.nist.gov/projects/post-quantum-cryptography
- Node 24 native crypto: https://nodejs.org/docs/latest-v24.x/api/crypto.html

## Verification on the proposed branch

- Node 24.24.0, Vitest 5.1.2: 65 tests across eight suites pass before and after the build.
- TypeScript typecheck and production build pass; tests are excluded from runtime build output.
- `npm audit` reports zero known vulnerabilities in the current production and development dependency tree after the tooling upgrade. This is not a guarantee of security.
- GitHub CI/deployment and actual chain/HSM integration have not been independently validated.

## Testnet integration follow-up

See [ONXC testnet integration and production gates](TESTNET_VALIDATION.md) for implemented isolated database and cryptographic adapters. This historical prototype review still governs the production HTTP boundary; no production readiness or independent audit claim is made.
