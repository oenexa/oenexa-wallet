# 05 — Deposit lifecycle: from address to accounting credit

[Handbook index](README.md) · [Previous: ledger](04-ledger-and-database.md) · [Next: withdrawals](06-withdrawals.md)

## Distinguish the three deposit concepts

**Prototype wallet address:** `WalletService.createAccount` and `MpcVaultService.deriveDepositAddress` generate non-depositable demo identifiers. `BlockchainDepositListener` models network observations and reorg states, but does not authenticate a node or create a durable proof. Its caller-provided values are never a source of funds in the candidate.

**Registered testnet deposit address:** dedicated external ML-DSA-65 public key with a key URI; deterministic native address SHA3-256(raw public key). The operator registers the owner/address relationship only after a challenge signature proves control. This is custody-oriented, not a user-held seed phrase. Registration does not credit money.

**Finalized chain credit:** after a transfer, the CLI asks two authenticated ONXC nodes to verify a supplied transaction identity and recipient. The amount is derived from agreed evidence. A valid payment must be canonical, finalized and meet configured confirmations. No user supplies a credit amount.

## Sequence: testnet candidate

```mermaid
sequenceDiagram
    actor Operator
    participant CLI as TestnetSettlement
    participant KMS as External signer
    participant RPC as Two-node quorum
    participant DB as PostgreSQL
    Operator->>CLI: Register owner + deposit key URI/public key
    CLI->>RPC: Check chain ID 2 and pinned genesis
    CLI->>KMS: Fresh domain-separated key proof challenge
    KMS-->>CLI: ML-DSA-65 signature
    CLI->>CLI: Verify against configured public key
    CLI->>DB: Append unique deposit-address assignment
    Note over Operator,DB: External faucet/testnet transfer happens on chain
    Operator->>CLI: verify-deposit TX_HASH ADDRESS
    CLI->>RPC: Verify finalized payment and canonical block
    RPC-->>CLI: Agreed sender, recipient, amount, block, confirmations
    CLI->>DB: Credit verified deposit inside writer transaction
    alt Exact duplicate
        DB-->>CLI: Existing journal ID
    else New valid external payment
        DB->>DB: Journal + postings + evidence + outbox
        DB-->>CLI: Committed journal ID
    else Conflict or invalid ownership
        DB-->>CLI: Reject; no credit
    end
```

## Source walk-through

1. [cli.ts](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/testnet/cli.ts) requires explicit testnet opt-in, config and exact argument arity. Initializes network/signer binding before operations. `check-network` is read-only and needs no DB or signer.
2. [TestnetSettlement.register](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/testnet/TestnetSettlement.ts) checks both nodes then requests a possession challenge from [RemoteOnxcSigner](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/custody/remoteSigner.ts), with domain, genesis, derived address and random bytes. It verifies against the registered public key and creates a mapping. The reserve signer itself cannot be a customer deposit address.
3. `creditDeposit(hash,to)` normalizes native 32-byte hash/address and calls `OnxcNodeQuorum.verifyDeposit`. Each node verifies JSON-RPC response ID/version/success, chain info ID 2 and block zero hash.
4. [verifiedRpc.ts](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/onxc/verifiedRpc.ts) calls `onxc_verifyPayment` with expected hash, recipient, minimum positive amount and confirmation policy. Requires status VERIFIED, verified=true, finalized=true, exact hash & recipient, positive uint64 amount, safe confirmation and height fields, and matching `onxc_blockByHeight` hash.
5. Quorum requires agreement on hash, sender, recipient, amount, block hash/height, retaining the lower confirmations. Distinct endpoint host names are required; real administrative independence must be established separately.
6. [PostgresTestnetLedger.creditVerifiedDeposit](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/persistence/PostgresTestnetLedger.ts) validates recipient registration; excludes senders that are registered deposit addresses or the configured reserve signer. Internal custody transfers cannot be counted as new customer credits.
7. Atomically find prior evidence or append journal `deposit:<normalized hash>`, debit RESERVE and credit owner AVAILABLE, store chain evidence and event. Exact prior sender/recipient/amount/block identity returns the existing journal. Changed identity rejects; confirmations may increase without crediting again.

## Edge cases and invariants

| Condition | Actual behavior / required action |
| --- | --- |
| Invalid hash, wrong chain/genesis, unknown recipient | Reject before credit |
| Unfinalized or too few confirmations | Reject; wait for verified evidence |
| Both nodes disagree or one is unavailable | Fail closed, no new credit |
| Same valid payment submitted repeatedly | Return existing journal ID; amount credited once |
| Same hash with changed canonical evidence | Throw conflict; do not post a second credit |
| Transfer between internal custody addresses | Reject customer credit |
| Verified payment later reorganized | No automatic compensating journal implemented; investigate and freeze as necessary under approved procedures |
| User asks for a rescan | Legacy ticket is a simulation; candidate operator verifies a known hash and registered address, not an automatic chain scanner |

### Missing production work

Native deposit finality is only as trustworthy as actual authenticated nodes and checked chain semantics. No independent light-client or consensus proof is implemented. No autonomous indexer, catch-up checkpoints, block-reorg compensation, multi-output/token-log keys, cross-network credit, customer address UI, automatic sweeps or reserve-liquidity reconciliation. Amounts credited to different deposit keys do not automatically reach the separate reserve signer. Before real custody add durable address lifecycle, independent node administration, audited confirmation/finality policy and reorg recovery, custody inventory and sweep policy, validated owner identity, reconciliation and exact API contracts.

[Continue to withdrawals](06-withdrawals.md).
