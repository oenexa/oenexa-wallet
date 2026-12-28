# 08 — Supporting wallet modules, risk and operational interfaces

[Handbook index](README.md) · [Previous: custody](07-cryptography-and-custody.md) · [Next: developer workflow](09-developer-workflow.md)

All services in this chapter are present in the merged prototype, also preserved in the candidate. They are **not automatically executed stages of the durable testnet workflow**. Do not integrate them into live money simply because a class or event exists.

## P2P escrow (model)

[P2pEscrowService.ts](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/src/service/P2pEscrowService.ts) records buyer and seller regional consent, validates distinct parties and amounts, and uses the same memory ledger as other composed services.

```mermaid
stateDiagram-v2
    [*] --> ASSET_LOCKED: create after consents + funded seller hold
    ASSET_LOCKED --> BUYER_PAID: buyer marks paid in time
    ASSET_LOCKED --> TIMEOUT_CANCELLED: timeout releases seller hold
    ASSET_LOCKED --> DISPUTED: either party
    BUYER_PAID --> ESCROW_RELEASED: seller release
    BUYER_PAID --> DISPUTED: either party
    ESCROW_RELEASED --> [*]
    TIMEOUT_CANCELLED --> [*]
```

Create debits seller 2101 and credits seller 2102. Release debits seller 2102 and credits buyer 2101, moving liabilities not blockchain assets. Timeout of unpaid locked order reverses hold. Only designated buyer can mark paid, seller can release; dispute locks workflow. Enum also names OFFER_MATCHED and RESOLVED, but order creation starts ASSET_LOCKED and no dispute resolution workflow is implemented. No actual fiat transfer verification, durable consent, dispute adjudication, timeout scheduler, or regulatory approval. Production requires authenticated party identity, reliable payment evidence, jurisdiction-specific requirements, durable holds, explicit adjudication and reconciliation.

## Withdrawal safety / fraud / compliance

| Module | Current actual behavior | Before production |
| --- | --- | --- |
| [WithdrawalGateService](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/src/service/WithdrawalGateService.ts) | Simulated security profile, whitelist scoped to user/asset/network/address, 24-hour cooling-off, anti-phishing, injected MFA verifier defaults false, model daily caps, large request flagged manual review with allowed=false; rescan ticket | Trusted identity and ownership, action-bound MFA challenge, genuine price source, durable scoped address book, atomic spend counters, real approval and monitored rescan |
| [TransactionFraudGuard](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/src/service/TransactionFraudGuard.ts) | In-memory rule evaluation of transaction pattern context and supplied sanctioned addresses | Verified external risk/transaction monitoring and independent workflow, calibrated policy, alert triage, fail-closed provider outage |
| [TravelRuleService](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/src/service/TravelRuleService.ts) | IVMS-style originator/beneficiary message and simulated evaluation; fake signature removed | Qualified compliance decision, validated party data, authorized secure exchange, privacy and retention policy, authenticated counterparty |

The gate consumes caller/profile numerical USD values in the model; these cannot establish real value or authorization. A real user gateway must assert tenant, user, entitlement, fresh step-up verification and exact intended recipient, asset/network, amount and fee before independently authorized financial command. Compliance decisions require actual jurisdiction-specific legal/compliance review, not merely a code class or configured limit.

## Reconciliation: liabilities vs assets

[ReconciliationEngine](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/src/service/ReconciliationEngine.ts) compares simulated physical balance supplied as input against memory-ledger vault assets, calculates exact delta at prototype precision, denies withdrawals before a balanced observation; arbitrary reset strings cannot lift the circuit breaker. This does not query independent real chain assets. Production needs frequent per-asset/network inventory, matched movement/journal IDs, consistent balance snapshots, pending/held liabilities, fees, sweeps and exception workflow. A single recorded reserve value is not proof of liquidity.

```mermaid
flowchart TD
    C["Canonical chain custody inventory"] --> Compare["Reconcile a consistent snapshot"]
    L["Authoritative journal including holds"] --> Compare
    P["Pending transactions, treasury and fees"] --> Compare
    Compare --> Decision{"Evidence and balances reconcile?"}
    Decision -->|Yes| Report["Record independently reviewed result"]
    Decision -->|No or unknown| Pause["Deny risky new withdrawals; investigate"]
    Pause --> Recovery["Approved compensating entries and external evidence"]
```

This is the recommended future reconciliation workflow, not an available automated production service.

## Proof of reserves (model)

[ProofOfReservesService](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/src/service/ProofOfReservesService.ts) builds SHA-256 Merkle tree over supplied liability records, generates inclusion proof, recomputes leaf in verifier and checks a trusted root. Attestation is marked UNVERIFIED_SIMULATION and auditorSignature is null. A valid inclusion proof only establishes inclusion in that tree, not correctness/completeness of every liability or actual control of assets. Independent ownership verification, liability completeness, privacy, asset/liability snapshot alignment and audited attestation are required. No financial solvency claim should be made from this code.

## Outbox and integration

[EventOutboxRelayerService](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/src/service/EventOutboxRelayerService.ts) models a memory queue, producer interface and retries. [Domain events](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/src/domain/events.ts) and [event catalogue](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/events/v1/event-catalog.json) define contracts. The candidate writes immutable `com.oenexa.wallet.testnet.<deposit|hold|settle>.v1` events with journal ID and network/chain metadata in the same DB transaction as postings; no real PostgreSQL-to-broker worker has been connected and catalogue alignment must be reviewed.

Future durable relay: read committed outbox records, publish with stable event ID, persist delivery cursor/status in a separate operational table, retry with bounded exponential delay, expose lag/alerts, consumer deduplicates by ID. Never publish pre-commit as financial truth or claim exactly-once distributed delivery by default.

## Dashboard and asset registry

[DashboardBootstrapService](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/src/service/DashboardBootstrapService.ts) returns demonstration holdings/notices/subaccounts, tab filtering, display masking and illustrative market data. The local HTTP sample hardcodes demo_user, validates tab, and cannot perform transactions. It is not a real customer UI or market-price service.

[DigitalAssetRegistry](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/src/registry/DigitalAssetRegistry.ts) stores asset/network metadata and helpers (patterns, flags, confirmations, fees, tags). Listing an asset is not enabling withdrawals/deposits, and pattern matching is not full cryptographic/network ownership validation. No real BTC/ETH/token or fiat settlement adapter exists. A future adapter must bind exact network, contract, native precision, canonical event identity, signature scheme, finality and reconcile before exposure.

[Continue to the developer workflow](09-developer-workflow.md).
