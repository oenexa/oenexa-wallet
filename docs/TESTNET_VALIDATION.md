# ONXC testnet: operator integration and launch gates

**Status: testnet integration candidate. Not approved for live custody, mainnet, or customer funds.**
This is an isolated authenticated operator CLI, not an authenticated customer-facing API. Main server readiness and money routes remain disabled. No mainnet configuration is accepted.

## Architecture and trust boundary

- PostgreSQL database `oenexa_wallet_testnet`, schema `wallet_testnet`. Exact integer nano-ONXC (9 decimals; no binary floating point). Append-only double-entry journals/postings and evidence, atomic outbox; shared transaction-scoped lock serializes holds and credits across processes. Negative balances and unbalanced journals rejected. A single immutable genesis/signer binding prevents accidental reuse across networks. Application role cannot delete data, mutate journals or change withdrawal identity.
- Two separately administered RPC hosts, mTLS credentials and scoped bearer tokens; each call validates response ID, chain ID 2, pinned genesis, and finalized canonical receipt. Agreement is required on payment identity and amount; never trust a callback, user-supplied amount, receipt alone or unconfirmed balance.
- KMS signing contract pinned to [oenexa-node](https://github.com/oenexa/oenexa-node/tree/498e978839c0fa0cc282a86f78212e572a5e7dc5), `internal/consensus/kms_client.go`. Sends only key URI and canonical payload; no transaction private key in wallet. Verifies returned ML-DSA-65 signature locally. Deposit key registration requires fresh signed possession challenge. Possession is not hardware provenance, protection or threshold MPC.
- Uses Node 24 native OpenSSL TLS 1.3, explicit `X25519MLKEM768` only. Requires certificate validation and client certificate plus scoped token. No classical-only transport fallback. ML-KEM key establishment is not a signature; the peer certificates may still use quantum-vulnerable classical authentication. PostgreSQL TLS is CA validated, not claimed post-quantum.
- Two independent, role-bound ML-DSA-65 authorization signatures over chain, genesis, sender, recipient, exact amount, gas price, nonce, timestamp, expiry and operation ID. This is dual authorization, **not MPC or a threshold signature**. Provider must enforce key policy independently of the wallet.
- Native ONXC `ONXTX01` wire encoding pinned to node commit above, `internal/core/transaction.go`, `tx_codec.go`, SDK `src/tx.ts`. Restricts to transfer type 1, chain ID 2, empty data, 32-byte addresses, uint64 units, fixed 21 transfer gas, SHA3-256 hash, ML-DSA-65 key/signature sizes. Testnet signatures cannot authorize chain-ID-1 mainnet transfers. Chain ID alone does not distinguish two networks reusing ID 2; retain network isolation and dedicated keys.
- Reserve journal is an accounting representation, not a proof of custody reserves. No token, cross-chain, multiasset or smart-contract operations.

## Provisioning (dedicated testnet only)

1. Provision PostgreSQL 17 on an isolated testnet deployment, TLS CA, owner/migration login separate from runtime login, non-login role `wallet_testnet_app`. Grant app role membership to runtime login only. Runtime must not own schema/db, be superuser, hold elevated roles or receive schema DDL access. Lock down role/network access, backups, logs, TLS, PITR. As owner, apply `migrations/001_onxc_testnet_wallet.sql` once then `migrations/grant-testnet-app.sql`. Do not run these against any production data or import simulated balances.
2. Obtain authorized **testnet-only** URLs for two genuinely independently operated nodes (or independent trusted gateways), chain ID 2 and genesis hash verified out-of-band from canonical chain release. Each must support both hybrid group and mTLS/bearer enforcement. Separate TLS credentials for each RPC and signer, provisioned in a secure secret store. Distinct DNS names alone do not prove independent nodes or authentication enforcement.
3. Provision OENEXA KMS/HSM ML-DSA-65 testnet-only reserve key URI, corresponding 1952-byte raw public key (binary or 3904 hex chars). Verify hardware identity, non-exportability and independent signing use policy before real usage. Provision independent deposit key(s) with scoped policies. Provider must accept the key-possession proof domain for deposit keys, and **only** authorized native transfer payloads for reserve key. No arbitrary-sign access for normal wallet users.
4. Provision risk and treasury ML-DSA-65 public keys as SPKI PEM, separately administered keys and signed approval generator under separate trust domains. Configure conservative amount and fee ceilings. For a testnet lifecycle the reserve address must already hold enough faucet/testnet assets for planned withdrawals and fees. Sweeping deposit balances and reconciliation are intentionally not implemented; do not infer funding from ledger alone.

Environment variables (paths refer to securely mounted files; never commit or paste secrets):

| Variable | Required value |
|---|---|
| ONXC_TESTNET_ENABLED | true (explicit opt-in) |
| ONXC_TESTNET_GENESIS_HASH | authentic testnet genesis hash |
| ONXC_TESTNET_CONFIRMATIONS | reviewed integer 2–10000 (minimum, not a security guarantee) |
| ONXC_TESTNET_RPC_A_URL / ONXC_TESTNET_RPC_B_URL | authorized HTTPS testnet JSON-RPC endpoint, different DNS hosts |
| ONXC_TESTNET_KMS_URL | authorized HTTPS signer endpoint |
| ONXC_TESTNET_RPC_A_{CA,CERT,KEY,TOKEN}_FILE | CA, client certificate, TLS private key and scoped token file |
| ONXC_TESTNET_RPC_B_{CA,CERT,KEY,TOKEN}_FILE | same, separate second endpoint credentials |
| ONXC_TESTNET_KMS_{CA,CERT,KEY,TOKEN}_FILE | same, separately scoped testnet signer credentials |
| ONXC_TESTNET_DATABASE_URL | PostgreSQL login URL for exact dedicated database, managed secret |
| ONXC_TESTNET_DB_CA_FILE | database CA PEM (required except explicitly local loopback test) |
| ONXC_TESTNET_LOCAL_DB | true only on disposable loopback DB (otherwise unset) |
| ONXC_TESTNET_SIGNER_KEY_URI | dedicated reserve testnet KMS key identifier |
| ONXC_TESTNET_SIGNER_PUBLIC_KEY_FILE | raw or hex ML-DSA-65 public key |
| ONXC_TESTNET_RISK_PUBLIC_KEY_FILE / ONXC_TESTNET_TREASURY_PUBLIC_KEY_FILE | unrelated ML-DSA-65 SPKI public PEMs |
| ONXC_TESTNET_MAX_AMOUNT_NANO / ONXC_TESTNET_MAX_FEE_NANO | positive canonical integer strings |
| ONXC_TESTNET_BROADCAST_ENABLED | unset/false by default; true only during authorized testnet broadcast |

## Validation sequence

With Node 24, run `npm ci && npm run typecheck && npm test && npm run build`. CI uses a disposable real PostgreSQL 17 service and an unprivileged runtime role, `scripts/provision-test-postgres.mjs`; the script creates a fresh isolated database and roles only, never resets an existing database or accesses a non-loopback server.

1. `npm run testnet -- check-network` (read-only checks on both endpoints; no DB/signer required). Then `npm run testnet -- check-nonce PUBLIC_RESERVE_ADDRESS` (also read-only, no DB/signer credentials required). This checks that both authenticated nodes agree on the exact nonce and echo the requested address after verifying chain ID and genesis. It is not proof of key possession, reserve funding, finality, or broadcast authorization. See the [live-testnet checklist](LIVE_TESTNET_TODO.md) for node RPC compatibility and deployment gates.
2. `npm run testnet -- register OWNER_ID DEPOSIT_KMS_KEY_URI DEPOSIT_PUBLIC_KEY_FILE`. Verify deposit address matches provider and a genuine testnet transfer. Neither the provider nor a user gets authority to set ledger balances.
3. Send a small faucet/testnet deposit; after required finality, `npm run testnet -- verify-deposit TX_HASH DEPOSIT_ADDRESS`. Verify repeat returns same journal ID; `npm run testnet -- balance OWNER_ID` matches exact nano units after process restart.
4. Risk and treasury independently authorize the same operation. Approval JSON fields (exact names): `id` UUID, `ownerId`, `genesisHash`, `from`, `to` normalized lowercase 64 hex, `amountNano`, `gasPriceNano`, `nonce`, `timestampNs` canonical decimal strings, `expiresAt` Unix milliseconds integer, `riskSignature`, `treasurySignature` canonical raw ML-DSA-65 signatures in base64. ID, fields and roles are signed as specified by `src/security/testnetApprovals.ts:approvalBytes`; 15-minute validity window. Sign independently, never use approval private keys in the wallet.
5. `npm run testnet -- prepare APPROVAL_JSON_FILE` reserves amount + maximum network fee durably; validates nonce on both nodes. `npm run testnet -- sign APPROVAL_JSON_FILE` verifies approval again and persists a native signature and transaction bytes before broadcast. Validate hash, recipient, chain ID, fee and nonce with node tools. Check signer's independently collected audit records and key attestation.
6. Only with testnet-only assets, explicit operator authorization and broadcast flag, `npm run testnet -- broadcast OPERATION_UUID`. If response lost, do not generate a fresh transaction/nonce. Check stored hash on both nodes; retry only identical stored bytes while approval is valid. `npm run testnet -- settle OPERATION_UUID` accepts exact finalized matching evidence and actual fee; repeated settlement returns existing journal. Disable broadcast flag.
7. Test restart at each step, race same withdrawal ID/nonce, duplicate receipt, one node disagreement/outage, TLS rejection, wrong chain/genesis, bad signature, fee discrepancy, stale/expired approvals, missing or tampered transaction. Document actual testnet transaction hashes, journal hashes and provider evidence in independent controlled test report.

A failed/unknown withdrawal retains a hold. There is deliberately **no automatic release**, nonce reuse, replacement transaction, or reversal on unverifiable evidence. A manual reconciliation and approved compensating journal workflow must be designed and audited before live use; do not edit postings or balances. This conservative adapter requires exact fee-cap equality for fixed-gas transfers: any discrepancy is held for reconciliation, not credited as a fee refund. Receipt fee semantics require live verification against the pinned node release; fee rounding, reorg/finality lifecycle, failed transactions, nonce conflicts and reserve movements are production blockers.

## Isolated CLI integration (no external services or assets)

The PostgreSQL CI job includes a compiled-CLI lifecycle test in
`src/tests/postgres/ledger.test.ts`. After the disposable database has been
provisioned, `npm run test:postgres` builds the CLI and runs the database suite.
The database lifecycle tests require `WALLET_DISPOSABLE_DB=true` and a dedicated
`WALLET_TEST_DATABASE_URL` at `127.0.0.1`; do not point it at an existing testnet
ledger. The provisioning script accepts only a disposable loopback administrator
URL and refuses to reset an existing database or roles.

The lifecycle test starts three ephemeral loopback HTTPS servers: two RPC
fixtures and one signer fixture. Each requires TLS 1.3 with
`X25519MLKEM768`, a dedicated client certificate and scoped bearer token.
It generates disposable local ML-DSA-65 keys and uses real signatures, real
PostgreSQL transactions and a fresh CLI process for each operation. It verifies:

- Network opt-in and chain ID rejection; key possession and address registration.
- Finalized deposit rejection when one node disagrees, exact integer deposit
  credit above JavaScript's safe integer range, and duplicate receipt idempotency.
- Rejection of tampered approvals and divergent nonces; durable exact amount
  plus fee hold; invalid signer response leaves the hold intact.
- Signing only after preparation; broadcast disabled by default; unknown
  broadcast outcome retains the signed bytes and hold; an authorized retry
  sends **identical** bytes rather than re-signing.
- No settlement before inclusion or on a fee discrepancy; exact final settlement,
  repeat settlement and one outbox event per journal across process restarts.

The separate `src/tests/postgres/preflight.test.ts` regression uses the same
authenticated loopback RPC fixtures with no PostgreSQL or custody signer
provider. It checks read-only `check-network` and `check-nonce`, rejecting an
old node response without an address echo, a wrong address, an unsafe nonce,
wrong chain or genesis, and node disagreement. It is included in the CI
database/CLI test job but can be run alone:

```sh
npm run build
npm exec -- vitest run src/tests/postgres/preflight.test.ts
```

The servers are fixtures, not a consensus network, and the signer is a
software test double, not KMS/HSM or threshold MPC. The two endpoints are
different loopback names, not independent operators. The test's synthetic
nano-ONXC amounts have no value. Neither passing this test nor the four-node
Docker Compose definition proves live network compatibility.

### Move from fixtures to the actual ONXC testnet

The node repository supplies
[`docker-compose.testnet.yml`](https://github.com/oenexa/oenexa-node/blob/main/docker-compose.testnet.yml)
with four local RPC port mappings and a
[`testnet-config.toml`](https://github.com/oenexa/oenexa-node/blob/main/deploy/k8s/testnet-config.toml)
for network ID 2. That configuration alone does not provision the wallet's
required authenticated hybrid-TLS RPC endpoints or signer. Before running the
operator sequence above, establish approved testnet RPC gateways with pinned
genesis and independent administration, provision a dedicated remote testnet
key and separate approval keys, and authorize only faucet/testnet assets.
Record actual chain receipts and provider audit evidence. Do not bypass
hybrid transport, substitute fixture keys, or enable customer/mainnet routes.

## Current evidence and limitations

Local validation: typecheck/build, native ML-DSA-65 signatures, test fixtures for RPC, actual local hybrid TLS handshake with mTLS and classical-only rejection, PostgreSQL 17 integration (durability, idempotency, exact integer arithmetic, negative balance/atomic journal invariants, competing holds, withdrawal settlement). CI is configured to repeat DB tests including the isolated CLI lifecycle. Local test-generated keys are for tests only, not a real KMS or HSM. Local fixtures are not a live ONXC testnet or independently trusted chain evidence.

Pending: actual authorized endpoints/genesis, signer credentials/key provisioning and custody provenance; testnet funds/transaction confirmation; review and independent audit. There is no independent audit or live testnet attestation yet.

## Independent production release gates (all require evidence)

- [ ] **Ledger:** choose the authoritative financial ledger between wallet and OENEXA Core, reconcile historical balances and custody liabilities, migration and restore drills, reconciliation/sweeping, audited compensations, pending/failed/reorg handling, daily reserve/fee reconciliation, event delivery and operational monitoring, availability/throughput load tests and database least privilege.
- [ ] **Custody:** provider-supported genuine threshold ML-DSA signing protocol where appropriate, independently controlled participants, threshold/key ceremony, no single-holder reconstructable transaction secret, signer policy enforcement, non-exportable hardware-backed key attestation, key rotation/recovery/backup and disaster recovery verified. Dual approvals do not satisfy this gate. A single KMS key does not establish MPC.
- [ ] **Cryptography:** on-chain signature interoperability and negative cases tested on pinned deployed node version, FIPS 203/204 algorithm use verified (not FIPS module validation claim), provider/build security review, independent verification of hybrid TLS configuration and post-quantum service authentication migration, credential rotation and crypto-agility across all chains/clients.
- [ ] **Identity & authorization:** real customer IAM, KYC/KYT, ownership checks, MFA, independent privileged access, signed policy approvals, fraud controls, withdrawal limits and destination policies, authenticated user gateway, compliance and privacy review.
- [ ] **Settlement:** complete testnet deposit/withdraw lifecycle including adversarial events, verified finality and receipt semantics, fallback/reconciliation; independent node administration and exact fees verified. Testnet validation does not establish production solvency.
- [ ] **Audit:** independent cryptography/custody/ledger reviewers plus external penetration test; audit scope includes HSM/MPC deployment, ONXC node, IAM, transport, backups, business logic and operational controls. Resolve critical/high findings, review lower findings and collect signed independent release approval from security, finance/reconciliation, chain operations, custody operations and compliance owners.
- [ ] **Release:** reviewed explicit production migration and deployment plan, controlled capped rollout and emergency stop, protected branch review, documented customer disclosures. Until all gates are satisfied, keep mainnet and customer-facing money functions disabled.

Standards: [NIST FIPS 203](https://csrc.nist.gov/pubs/fips/203/final) key encapsulation; [NIST FIPS 204](https://csrc.nist.gov/pubs/fips/204/final) digital signatures. These standards do not certify OENEXA or establish end-to-end quantum safety.
