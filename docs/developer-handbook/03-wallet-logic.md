# 03 — Fundamental wallet logic

[Handbook index](README.md) · [Previous: architecture](02-architecture.md) · [Next: financial ledger](04-ledger-and-database.md)

## A wallet is a financial state machine, not a balance field

A custodial wallet needs to answer four separate questions: whose assets are being accounted for, where those assets are controlled, whether a proposed action is authorized, and whether it has settled on the actual blockchain. A developer must not confuse any of these.

| Concept | Meaning in OENEXA |
| --- | --- |
| Owner | Internal customer/owner identifier; prototype caller or trusted testnet operator supplies it. Production IAM ownership is still required. |
| Wallet account | Prototype record with account ID, owner, created time and non-depositable address; not a private key. |
| Address | Network-specific public identifier. Prototype `demo_` is not a chain address. Testnet native ONXC address is derived from a ML-DSA public key. |
| Asset | Financial denomination; registry lists many, but simulation supports five and durable candidate supports native ONXC testnet only. |
| Available | Liability currently not held. It is not a promise that a reserve signer has liquid on-chain money. |
| Held/locked | Liability encumbered by a withdrawal or (in simulation) escrow. Total user liability includes both. |
| Journal and posting | Immutable accounting action and individual debit/credit legs. |
| Operation | Requested or observed workflow with idempotency identity and guarded lifecycle. |
| Chain transaction | Native signed bytes identified by a cryptographic hash, accepted or rejected by the chain. |
| Chain evidence | Authenticated observations tying a transaction to canonical block and confirmations. Not a complete independently verified consensus proof. |

### Why private keys and balances are different

A blockchain does not know the internal customer ID or wallet's PostgreSQL account. A signer can control a reserve or deposit address without the wallet keeping the secret. An internal credit means the service owes a customer a denomination; the underlying asset still needs independent reconciliation. The future product must choose custody vs self-custody explicitly; the present code is a custody-oriented model.

## Merged prototype account creation

Source: [WalletService.ts](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/src/service/WalletService.ts), [createWalletServices.ts](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/src/application/createWalletServices.ts).

- `createAccount(userId)` validates a nonblank user, rejects a duplicate owner, generates a `wlt_` UUID record and separate `demo_` UUID identifier.
- Keeps account/owner mapping in memory, emits a cloned simulated account-created event.
- Does not derive a blockchain address, provision a key, save a password or allocate on-chain funds.
- `getBalance(accountId, asset)` resolves the owner and queries the shared ledger. Available, locked and total are exact formatted decimal strings.
- `recordDeposit` and `withdraw` are **in-process simulation bookkeeping helpers**. Deposit inputs include caller-provided amount/hash/confirmation count; the deposit reference is used for idempotent journal and event. Withdraw writes a simulated debit and event, not a broadcast or authenticated request.
- `createShieldedNote` hashes random material and metadata; it creates no funded note, ZK proof, nullifier ledger or spend mechanism. Never market this method as privacy custody.

In-memory ledger and maps disappear on process restart; do not make real identities or client deposits depend on them.

## Two incompatible amount contracts

| Contract | Representation | Example |
| --- | --- | --- |
| Prototype `src/domain/amount.ts` | Decimal string with at most eight fraction digits converted to BigInt at scale 100,000,000 | "1.25" becomes 125,000,000 units; display "1.25000000" |
| Candidate `src/onxc/units.ts` | Canonical integer string or BigInt nano-ONXC, nine decimals | "1250000000" nano means 1.25 ONXC |

The prototype permits ONXC, USDT, BTC, ETH and EUR under its fixed scale; this is not network-specific precision. Candidate unit parser rejects fractions, signs, exponential forms, noncanonical leading zeros, out-of-range uint64 and zero when positivity is required. Native addresses/hashes normalize to 64 lowercase hex characters with optional 0x input and reject zero. Never use `parseFloat`, JS floating-point amounts, or add values belonging to different assets or scales. Converting between the tracks would require verified migration, not arithmetic alone.

## Prototype transaction state machine

[TransactionStateMachine.ts](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/src/service/TransactionStateMachine.ts) defines deposit and withdrawal workflow. Although the type union also includes INTERNAL_TRANSFER and EXPIRED, creation rejects internal transfers and no expiry processing transition is implemented.

```mermaid
stateDiagram-v2
    [*] --> CREATED
    CREATED --> PENDING
    CREATED --> UNDER_REVIEW
    PENDING --> UNDER_REVIEW
    UNDER_REVIEW --> PENDING
    CREATED --> CANCELLED
    PENDING --> CANCELLED
    CREATED --> FAILED
    PENDING --> FAILED
    UNDER_REVIEW --> FAILED
    PENDING --> CONFIRMING
    CONFIRMING --> CONFIRMING: increasing observations
    CONFIRMING --> COMPLETED: required confirmations met
    COMPLETED --> [*]
    FAILED --> [*]
    CANCELLED --> [*]
```

Actual rules:

1. `createTransaction` validates asset, positive amount, fee, confirmation threshold, TTL and user/idempotency key. A withdrawal immediately debits available/credits held for amount + fee; deposit has no hold and fee must be zero.
2. Same user and idempotency key, same normalized intent returns a copy. Changed content is rejected.
3. Review/pending/cancel/fail are guarded; only owner can cancel before broadcast. A valid pre-broadcast cancellation/failure releases the held amount once.
4. `transitionToConfirming` accepts simulated transaction hash and nondecreasing confirmation count, rejects changed hash or duplicate asset/hash on another transaction in this instance. Completion occurs when the threshold is met.
5. Completion posts deposit or debits held, credits vault amount and (when positive) simulated fee revenue. Terminal state cannot be re-entered as a new withdrawal.
6. State/audit trail/chain association and accounting are in memory. Observations are supplied, not authenticated. No durable transaction boundary across those maps; no background TTL scheduler or post-broadcast recovery.

**Do not reuse this release-on-failure logic in real chain settlement.** The actual candidate is stricter: PREPARED → SIGNED → BROADCAST → SETTLED (also SIGNED → SETTLED after a lost response). It retains holds under uncertainty. See [withdrawals](06-withdrawals.md).

## Happy-path mental model and non-happy path

```mermaid
flowchart TD
    Start["Money operation request or observation"] --> V{"Validated identity / evidence?"}
    V -->|No| Reject["Reject without credit or spending"]
    V -->|Yes| Exact["Parse canonical units and network"]
    Exact --> Kind{"Deposit or withdrawal?"}
    Kind -->|Deposit| Evidence["Verify finalized chain transfer"]
    Evidence --> Post["Append balanced journal once"]
    Kind -->|Withdrawal| Funds{"Sufficient available and approved?"}
    Funds -->|No| Reject
    Funds -->|Yes| Hold["Reserve amount + fee"]
    Hold --> Sign["Sign exact approved intent"]
    Sign --> Persist["Persist signed bytes"]
    Persist --> Send["Broadcast exact bytes"]
    Send --> Final{"Matching finalized receipt?"}
    Final -->|Yes| Post
    Final -->|Unknown or conflicting| Reconcile["Keep hold; investigate evidence"]
    Post --> View["Derived balance and committed event"]
```

The diagram is a target accounting mental model; the candidate implements the isolated testnet parts (operator authorization rather than customer IAM). Not every original product feature goes through this workflow. Future developers should use it as an invariant checklist when adding a real feature.

[Continue to financial ledger](04-ledger-and-database.md).
