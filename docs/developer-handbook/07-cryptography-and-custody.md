# 07 — Post-quantum security, native transactions and custody

[Handbook index](README.md) · [Previous: withdrawals](06-withdrawals.md) · [Next: supporting modules](08-supporting-modules.md)

## First, separate cryptographic jobs

| Property | Mechanism in scope | What it establishes / does not establish |
| --- | --- | --- |
| Authorization | ML-DSA-65 signatures (NIST FIPS 204) | Integrity and control of the corresponding approval/signing key; independent policy verification is separate |
| Native transaction signature | ONXC codec + ML-DSA-65 | Local validity of exact candidate bytes; real validator compatibility remains unproven |
| Session key establishment | X25519 + ML-KEM-768 hybrid TLS 1.3 | Resistance against known quantum attacks in key establishment when peer protocol and implementation are secure; not a signature |
| Transport peer authentication | CA/hostname, client TLS certificate and scoped bearer | Authenticates configured service under credential policy; certificates may be classical |
| Accounting/event fingerprint | SHA-256; ONXC address and transaction hash use SHA3-256 | Data identity and tamper detection in appropriate contexts; hash alone is not spending authority, MPC or privacy proof |
| Key custody | External KMS contract | Remote sign/verify; no HSM provenance or threshold MPC proven |

See [NIST FIPS 203](https://csrc.nist.gov/pubs/fips/203/final) and [FIPS 204](https://csrc.nist.gov/pubs/fips/204/final). Use of the standardized algorithms is not FIPS module validation or independence certification.

## Merged prototype: real internal approvals, simulated vault

[PostQuantumAuthorization](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/src/security/PostQuantumAuthorization.ts) uses Node 24 native ML-DSA-65 verification. It requires three distinct configured public keys, role-bound versioned intent bytes, valid external full signatures and a validity window. [MpcVaultService](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/src/service/MpcVaultService.ts) models HOT/WARM/COLD tiers, policy limits/KYC/delay and two-of-three independent approvals. Default runtime has no keys configured; approvals fail. `submitKeyShare` is a compatibility name for a **full signature**, not a share. It does not derive chain addresses or produce signed transaction hash. Sweep evaluation is a model recommendation. Tier thresholds use simulated policies, not approved production limits.

## Candidate native ONXC encoding

Code: [src/onxc/transaction.ts](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/onxc/transaction.ts), [units.ts](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/onxc/units.ts). We inspected [oenexa-node at 498e978839c0fa0cc282a86f78212e572a5e7dc5](https://github.com/oenexa/oenexa-node/tree/498e978839c0fa0cc282a86f78212e572a5e7dc5) (particularly internal/core/transaction.go, tx_codec.go, types.go and sdk/typescript/src/tx.ts) to align the transfer format. The codec constrains the feature to version 1, transfer type 1, testnet chain ID 2, empty data; does not support chain ID 1, tokens, contracts, memos or shielded operations.

| Field in fixed bytes | Encoding and length |
| --- | --- |
| version, type | 1 byte each, both 1 |
| chain ID, nonce | unsigned 64-bit big-endian each; chain ID 2 |
| from, to | 32 raw bytes each; normalized hex at boundary |
| amount, gas limit, gas price | unsigned 64-bit big-endian each; amount nano, gas limit 21 |
| timestampNs | unsigned big-endian 8 bytes with positive signed int64 upper bound |
| Fixed section | 114 bytes total |

Public key is 1,952 raw bytes (SPKI wrapping with correct algorithm identifier for Node verification); signature is 3,309 bytes. Address = SHA3-256(raw public key) and sender must match it. Amount + 21 × gas price cannot exceed uint64.

```text
signing payload = fixed[114] || empty_data_length[4] || raw_key[1952]
                = 2070 bytes
hash            = SHA3-256(signing_payload || signature[3309])
wire transfer   = ASCII "ONXTX01"[7] || fixed[114] ||
                  empty_data_length[4] || key_length[4] || raw_key[1952] ||
                  signature_length[4] || signature[3309] || hash[32]
                = 5426 bytes
```

Lengths are 32-bit big-endian; empty data contains no additional bytes. `signingPayload` validates exact address/units and returns bytes; `verifyAndEncodeTransfer` calls native `verify(null, payload, key, signature)`, checks lengths and computes hash/wire. Tampering with any signed field invalidates the signature. Genesis is bound in off-chain approval and database/RPC policy, not directly encoded in native payload; another chain reusing chain ID 2 is a residual replay concern. Separate keys and network isolation matter.

## What the actual external signer does

```mermaid
flowchart LR
    R["Risk private key outside wallet"] --> A["Role approval verification"]
    T["Treasury private key outside wallet"] --> A
    A --> Hold["Persist authorized hold"]
    Hold --> Payload["Canonical ONXC signing payload"]
    Payload --> Adapter["RemoteOnxcSigner"]
    Adapter -->|key_uri plus payload_base64| KMS["Configured external KMS contract"]
    KMS -->|signature_base64| Adapter
    Adapter --> Verify["Local ML-DSA verification + native encoding"]
    Verify --> Store["Persist exact raw bytes and hash"]
```

[Remote signer source](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/custody/remoteSigner.ts) uses key URI and raw public key; requests signature using the existing node contract in `internal/consensus/kms_client.go`. Response encoding must be canonical base64; verification is against the configured key. For registration it challenges a deposit key using a fresh domain-separated payload; for withdrawals it signs the exact prepared native payload. Spending private key is never intentionally loaded by this wallet; TLS client private credentials still exist in the operator process. Do not treat successful signature as proof of hardware custody.

### MPC, HSM, multisignature and approval are different

- **Dual control / independent approvals:** two separate full signatures over policy intent; helps enforce separation of duty. Candidate requires RISK + TREASURY before KMS. Independent key material does not prove independent personnel or infrastructure.
- **HSM:** may protect an individual private key and perform non-exportable signing. Its vendor/support, attestation, configuration, policy and actual key lifecycle must be verified; HSM alone does not establish threshold control.
- **True MPC/threshold signature:** distributed key generation and signing using shares; no participant should hold or reconstruct the complete usable spending key under the expected threat model. The resulting signature must satisfy actual ONXC validation. A provider-specific, reviewed threshold ML-DSA implementation and genuine independent trust domains are required; traditional ECDSA MPC support is not ML-DSA support.
- **On-chain multisignature:** validator/account policy requires multiple signatures on a transaction. Different from off-chain approval or MPC; no such ONXC policy is proven here.

**Current state:** genuine HSM or MPC is neither implemented by this repository nor verified via provider. User selected the existing OENEXA KMS/HSM if already provisioned, but no actual service endpoint or attestation has been supplied. Future custody proof must cover key-generation ceremony, hardware attestation, non-exportability, independent signing policy, quorums, share recovery, key revocation/rotation, incident drills and audited testnet use. The key service must reject unauthorized signing independently even if wallet process is compromised.

## Hybrid communications

[HybridJsonClient](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/transport/hybridJsonClient.ts) explicitly selects TLS 1.3 and `X25519MLKEM768` only using Node/OpenSSL. Requires HTTPS, CA/hostname verification, client cert/key and scoped bearer token; rejects URL credentials/query/fragment, missing credentials, malformed responses, non-200, over 1 MiB request/response and 10-second timeout. No redirects or classical-only fallback. Each RPC and signer receives its own credentials. PostgreSQL uses CA-validated TLS outside explicit local exception; not claimed PQ. Actual remote endpoint support, enforcement of mTLS/token and operational rotation still need validation. TLS certificate chains may rely on classical signatures.

## Quantum threat model

A sufficiently capable fault-tolerant quantum computer would threaten classical public-key schemes such as ECDSA and EdDSA via Shor-type attacks. ML-DSA/ML-KEM are standardized to resist known quantum attacks in their specified use, not guaranteed immune to all future cryptanalysis or side channels. Hashes retain different quantum security margins. Classical Bitcoin/Ethereum native spending rules remain classical even if the wallet adds off-chain ML-DSA approval. Cryptography does not prevent app bugs, compromised operators, fraudulent deposits, ledger corruption, naive key backup, RPC compromise, malware or insolvency.

**Answer: the candidate has real PQ-aware components, but OENEXA is not demonstrably quantum-safe end-to-end.** On-chain validator interoperability, custody attestation, PQ service authentication migration, key recovery, cryptographic agility and independent audit are still gates.

[Continue to supporting modules](08-supporting-modules.md).
