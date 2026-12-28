# 04 — Double-entry financial ledger and PostgreSQL

[Handbook index](README.md) · [Previous: wallet logic](03-wallet-logic.md) · [Next: deposits](05-deposits.md)

## Accounting before code

Every journal must have two or more positive postings and total debit = total credit **within one asset**. An asset account is debit-normal: debit increases the asset, credit reduces it. A customer liability is credit-normal: credit increases what the service owes, debit reduces it. Available to held is a reclassification of liabilities; it does not move blockchain assets.

The merged prototype's [DoubleEntryLedgerService](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/src/service/DoubleEntryLedgerService.ts) chart defines 1101 BTC vault, 1102 ETH/USDT vault, 1103 ONXC vault, 1201 cold storage, 1301 clearing, 2101 available client liabilities, 2102 held client liabilities, 3101 equity and 4101 fee revenue. These names do not prove actual vaults or bank accounts. It uses per-asset BigInt net changes, enforces nonnegative client liabilities, returns copies and rejects conflicting reference replay. It caches balances in memory; no durable transaction or solvency proof.

## Candidate — isolated native ONXC testnet

The candidate uses `RESERVE` (asset, owner_id empty), `AVAILABLE` and `HELD` (liabilities, nonempty owner). All amounts at the DB boundary are exact integer nano-ONXC strings backed by BigInt and PostgreSQL NUMERIC. Each posting is positive, bounded by uint64. Balances derive from summed postings, potentially exceeding individual posting limits, not a mutable balance column.

| Journal kind | Debit | Credit |
| --- | --- | --- |
| DEPOSIT A | RESERVE A | AVAILABLE A for registered owner |
| HOLD A + cap F | AVAILABLE A + F | HELD A + F |
| SETTLE actual fee f | HELD A + F | RESERVE A + f; AVAILABLE F − f if positive |

The DB settlement journal permits an unused-cap return, but the live candidate RPC adapter insists actual fee equals fixed cap. Different fee evidence is rejected for reconciliation; never treat it as an automatically approved refund.

### Exact worked example from the PostgreSQL tests

Example units are nano-ONXC, not whole coins. Consider one isolated owner and zero initial balance:

| Event | Available | Held | Reserve | Debit / credit legs |
| --- | ---: | ---: | ---: | --- |
| Deposit 1000 | 1000 | 0 | 1000 | Dr reserve 1000; Cr available 1000 |
| Prepare send 700 with gas price 1 | 279 | 721 | 1000 | Dr available 721; Cr held 721 |
| Matching final send with fee 21 | 279 | 0 | 279 | Dr held 721; Cr reserve 721 |

Total liabilities equal 279 in this simplified example. Two concurrent requests for 700 + 21 cannot both consume 1000: the first hold commits, the second fails before crediting held. A unit value of 9007199254740993 (above JS safe integer) is tested and preserved exactly. This example says nothing about whether the reserve signer owns 1000 on-chain: deposit addresses and reserve signer may be separate.

## Schema relationship diagram

```mermaid
erDiagram
    NETWORK_BINDING {
        boolean singleton PK
        text genesis_hash
        text signer_address
        text signer_key_uri
    }
    DEPOSIT_ADDRESSES {
        uuid id PK
        text owner_id
        text address UK
        text key_uri
        bytea public_key
    }
    JOURNALS {
        uuid id PK
        text reference_id UK
        text kind
        text fingerprint
        xid8 created_in_xact
    }
    POSTINGS {
        uuid id PK
        uuid journal_id FK
        text account_code
        text owner_id
        text direction
        numeric amount_nano
    }
    WITHDRAWALS {
        uuid id PK
        text approval_digest UK
        text signer_address
        numeric nonce
        text destination
        numeric amount_nano
        numeric fee_cap_nano
        text state
        bytea raw_transaction
        text tx_hash UK
        uuid hold_journal_id FK
        uuid settlement_journal_id FK
    }
    CHAIN_EVIDENCE {
        uuid id PK
        text tx_hash UK
        text block_hash
        numeric block_height
        integer confirmations
        uuid journal_id FK
    }
    OUTBOX_EVENTS {
        uuid id PK
        uuid journal_id FK
        text event_type
        jsonb payload
    }
    JOURNALS ||--|{ POSTINGS : records
    JOURNALS ||--o| CHAIN_EVIDENCE : proves_observation
    JOURNALS ||--o| OUTBOX_EVENTS : emits
    JOURNALS ||--o{ WITHDRAWALS : holds
    JOURNALS o|--o{ WITHDRAWALS : settles
```

Relationship lines reflect actual foreign keys; journals written by the workflow have an outbox event, but the SQL schema allows no outbox row for a direct journal insert. Network binding and deposit registration are logical dependencies, not foreign keys from other tables. The binding is a singleton. The migration uses an isolated database named `oenexa_wallet_testnet`, schema `wallet_testnet`.

| Table | Invariant / responsibility |
| --- | --- |
| network_binding | Insert once; genesis, reserve signer address, key URI cannot change via runtime role |
| deposit_addresses | Unique public address with owner/key URI/raw public key; append-only assignment |
| journals | UUID, unique reference, kind, SHA-256 fingerprint, creating transaction ID (xid8), timestamp |
| postings | FK to journal, code/owner/direction/positive NUMERIC; cannot append to already committed journal |
| withdrawals | Immutable intent, unique approval digest, unique signer/nonce, unique hash; state, raw bytes and linked hold/settlement journal |
| chain_evidence | Unique transaction hash and journal link; canonical block, height, confirmations, actors and amount |
| outbox_events | Unique journal link and immutable event payload; actual broker relay not implemented |

## Write transaction: sequence and concurrency

```mermaid
sequenceDiagram
    participant App as Testnet workflow
    participant DB as PostgreSQL
    App->>DB: BEGIN and transaction advisory lock
    App->>DB: Check reference / operation / evidence
    DB-->>App: Existing ID or current state
    Note over App,DB: Same exact reference returns existing result; changed content rejects
    App->>DB: Derive current balances from postings
    App->>App: Calculate exact net changes and verify nonnegative
    App->>DB: Insert journal, postings, outbox, workflow evidence
    App->>DB: COMMIT
    DB->>DB: Deferred balance and journal constraints
    alt Constraints satisfied
        DB-->>App: Committed durable ID; lock released
    else Any error
        DB-->>App: Failure; rollback, no partial money change
    end
```

Implementation:

- [testnetDatabase.ts](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/persistence/testnetDatabase.ts) creates a pool (max five) with connection, statement and idle-transaction timeouts. Enforces exact DB and restricted non-owner role. Requires CA validation for nonlocal connections; explicit loopback test exception only.
- `writerTransaction` takes one transaction-scoped advisory lock across cooperating processes, commits or rolls back and releases client. A posting-insert trigger acquires the same lock. Conservative serialization is adequate for a testnet baseline; it is not measured production throughput. See [PostgreSQL 17 advisory locks](https://www.postgresql.org/docs/17/functions-admin.html#FUNCTIONS-ADVISORY-LOCKS).
- [testnetJournal.ts](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/persistence/testnetJournal.ts): `balanceUnits`, `appendJournal`. Validate code/owner/direction/amount; check balance; compare unique reference and content fingerprint (ordered postings plus event); insert journal and postings and outbox atomically. Use prepared parameters. Caller must be inside writerTransaction.
- [migration](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/migrations/001_onxc_testnet_wallet.sql): deferred triggers require balanced journal with at least two postings and nonnegative balances; mutation/append guards and transition triggers prevent rewriting committed data. [Grants](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/migrations/grant-testnet-app.sql) restrict runtime updates to state fields, allow scoped select/insert.
- [PostgresTestnetLedger.ts](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/src/persistence/PostgresTestnetLedger.ts) checks binding, deposit ownership, internal movements, unique observations, approval digest, holds, signed bytes, state and settlement.

### What constraints cannot prove

A runtime role can insert allowed records. SQL integrity alone does not establish that a payment or approval was authentic; only the trusted workflow validates those external proofs. A compromised administrative DB role can change the schema. The source does not establish externally anchored audit integrity, independent financial ownership, real reserves, automated reconciliation, reorg reversal, cancellation, fee variance handling or deposit sweep. A global lock also constrains throughput. Production needs review of transaction isolation, journal semantic constraints, role separation, account-level concurrency, consistent snapshot/reconciliation, backup/PITR restore, operational scale, and a single authority shared with OENEXA Core.

For correction, design append-only compensating events linked to the source journal and independent approval evidence; never update committed postings to make a displayed balance match an expectation.

[Continue to deposits](05-deposits.md).
