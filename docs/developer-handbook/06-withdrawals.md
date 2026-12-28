# 06 — Withdrawal lifecycle: reserve, sign, broadcast, settle

[Handbook index](README.md) · [Previous: deposits](05-deposits.md) · [Next: cryptography](07-cryptography-and-custody.md)

## Why withdrawals are the most sensitive workflow

A financial withdrawal couples a reversible internal accounting hold to an irreversible external action. A timeout does not mean the chain rejected a transaction. If a wallet releases a hold and constructs another transfer when a previous broadcast was merely slow, customers may spend twice and the reserve can lose money. The candidate therefore persists exact signed bytes before submission and does not automatically unlock uncertain funds.

The merged HTTP prototype refuses money operations (503). Its original in-memory withdrawal helper is bookkeeping only. The durable workflow below is **PR #2, isolated operator testnet, native ONXC only**.

## Implemented durable state transitions

```mermaid
stateDiagram-v2
    [*] --> PREPARED: dual approvals, valid nonce, funded hold
    PREPARED --> SIGNED: verified remote signature and exact bytes persisted
    SIGNED --> BROADCAST: explicitly enabled testnet submission
    SIGNED --> SETTLED: exact final receipt after uncertain broadcast
    BROADCAST --> SETTLED: exact final receipt
    SETTLED --> [*]
```

| State | Durable facts | Funds |
| --- | --- | --- |
| PREPARED | Owner, UUID, exact approval digest/intent, signer, nonce, amount, fee cap, expiry, hold journal | Amount + fee held; no raw transaction/hash |
| SIGNED | Above plus verified native bytes and unique transaction hash | Held; exact bytes immutable |
| BROADCAST | Stored bytes submitted, matching returned hash; does not establish finality | Still held |
| SETTLED | Canonical evidence, actual fee, settlement journal and outbox | Held debited, reserve reduced; final balance derived |

No durable FAILED, CANCELLED, EXPIRED, REVERSED or REPLACED state is implemented. An expired PREPARED operation remains held and requires controlled reconciliation. This is intentionally conservative; production must add safe recovery workflows, not insert free-form state values.

## End-to-end sequence

```mermaid
sequenceDiagram
    actor Risk
    actor Treasury
    actor Operator
    participant App as TestnetSettlement
    participant RPC as Two-node quorum
    participant DB as PostgreSQL
    participant KMS as Remote signer
    Risk-->>Operator: Independent signature on exact intent
    Treasury-->>Operator: Independent signature on same intent
    Operator->>App: prepare approval
    App->>App: Verify policy, roles, expiry, genesis, exact fields
    App->>RPC: Check both nonces
    App->>DB: Atomically reserve amount + fee; persist operation
    Operator->>App: sign same approval
    App->>App: Verify approvals and durable digest again
    App->>RPC: Verify current nonce
    App->>KMS: Canonical native signing payload
    KMS-->>App: ML-DSA-65 signature
    App->>App: Verify signature, encode wire bytes, derive hash
    App->>DB: Persist signed bytes and hash atomically
    Operator->>App: broadcast UUID (explicit testnet flag)
    App->>DB: Retrieve immutable bytes
    App->>App: Re-verify signature, bytes, hash and expiry
    App->>RPC: Check both networks; submit exact bytes to A
    RPC-->>App: Matching hash
    App->>DB: Mark BROADCAST
    Operator->>App: settle UUID
    App->>RPC: Verify finalized payment + receipt on both nodes
    RPC-->>App: Agree exact amount, destination, sender, fee and block
    App->>DB: Atomically settle hold; append evidence/event
    DB-->>App: Settled journal ID
```

## Source-level contract

### 1. Authorization

[TestnetApprovals](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/security/testnetApprovals.ts) parses a UUID, owner ID, genesis hash, from/to addresses, canonical decimal integer amount/gas price/nonce/nanosecond timestamp, numeric expiry in Unix milliseconds, and two base64 signatures. RISK and TREASURY must be distinct configured ML-DSA-65 public keys.

The role-specific UTF-8 bytes are an ordered JSON array from `approvalBytes(intent, role)`:

```text
["oenexa.wallet.testnet.withdrawal.v1", role, "2", id, ownerId,
 genesisHash, from, to, amountNano, gasPriceNano, nonce,
 timestampNs, expiresAt]
```

The above is a field-order illustration, not literal bytes with formatting or a reusable approval. Sign exactly the bytes from the function (no whitespace changes). Parse normalizes UUID and hex, then verifies each role on its own domain. Expiration must be future and no more than 15 minutes away; timestamp is bounded to 15 minutes past/30 seconds future; configured max amount and max gas cost apply. Recipient cannot equal sender. Digest = SHA-256(risk payload || risk signature || treasury signature); changing signatures can change the digest even for same intent, so preserve the original approval for retries.

### 2. Reservation and nonce

`TestnetSettlement.prepare` verifies approval, requires configured reserve signer, checks existing UUID/digest first, and checks nonce agreement on both nodes for new operation. `PostgresTestnetLedger.prepare` reserves **amount + 21 × gasPriceNano**, prevents internal deposit-address destination, validates key/address and bounds, and stores the withdrawal in the same writer transaction as the hold. Unique signer+nonce and approval digest protect the operation from races. A valid replay returns existing state; a different approval with the same operation ID conflicts.

A DB hold reserves accounting liabilities, not a balance on the chain. Live spendable reserve and pending nonce/liquidity policy remain to prove.

### 3. Native signing

`sign` re-verifies exact approval and digest, requires prepared hold, checks current nonce again, asks configured remote signer for signature of canonical transfer payload. The wallet verifies the 3,309-byte ML-DSA-65 signature and derives wire bytes/hash. `persistSigned` locks row, revalidates signature/bytes/hash; the first valid persisted signature wins. Concurrent valid signatures never overwrite the existing bytes. Remote signer private key is not a wallet argument.

### 4. Broadcast

`broadcast` requires `ONXC_TESTNET_BROADCAST_ENABLED=true`. Fetches stored operation, refuses PREPARED or missing bytes, returns stored hash for SETTLED, refuses expired remaining broadcast. Reconstructs from immutable intent and signature, checks exact hash and bytes, verifies both nodes' chain/genesis then calls node A. The returned transaction hash must equal stored hash. Only then mark BROADCAST. Neither this step nor a success response credits/debits further accounting.

### 5. Settlement

`settle` accepts a persisted signed withdrawal, not user-supplied receipt. Both nodes verify finalized canonical payment and exact sender/recipient/amount. Receipt must have success status, exact transaction hash, block hash/height, from/to; gas used 21 and positive effective gas price. Fee must equal cap under current RPC rules. Lock operation, check immutable identity, append SETTLE journal, chain evidence/outbox; mark SETTLED atomically. Exact re-observation returns original journal; mismatching fee/block evidence rejects. Signed → settled is legal when network accepted the bytes but broadcast acknowledgment/state update was lost.

Sources: [orchestration](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/testnet/TestnetSettlement.ts), [ledger](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/persistence/PostgresTestnetLedger.ts), [verified RPC](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/onxc/verifiedRpc.ts).

## Crash, retries and recovery (critical)

| Crash/failure boundary | What can be safely inferred | Response |
| --- | --- | --- |
| Before PREPARED commit | No durable hold unless commit outcome uncertain | Query by operation ID before repeating same approval |
| After PREPARED, before signing | Hold exists | Verify exact approval and current nonce; if changed or expired, investigate |
| Signer times out | No persisted bytes unless another request won | Read DB state; repeat same authorized signing only if still PREPARED and valid |
| After SIGNED, before network | Exact raw bytes stored | Do not construct replacement; broadcast exact stored bytes only under explicit testnet approval |
| Network timeout or response hash mismatch | Transaction may already exist | Keep hold; look up the stored hash on both nodes; do not generate new nonce/transaction |
| Network success but crash before markBroadcast | Chain may have accepted the transfer | A matching finalized receipt can settle from SIGNED |
| Fee disagreement, reverted transaction, reorg or unknown finality | Cannot prove intended settlement | Stop automatic processing and investigate; no automatic release or replacement |
| Settle repeated after DB commit | Durable state and receipt evidence exist | Identical result returns same journal ID; conflicts reject |

No method currently resolves an abandoned hold safely. Before live use, define accepted proof that the original external side effect cannot settle, design separately authorized compensating journals, retain operation/evidence history, implement nonce manager and liquidity reservations, and exercise recovery with independent reviewers. Do not repair by modifying postings or state directly.

[Continue to cryptography and custody](07-cryptography-and-custody.md).
