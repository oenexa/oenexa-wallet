# 09 — Developer onboarding and engineering workflow

[Handbook index](README.md) · [Previous: supporting modules](08-supporting-modules.md) · [Next: validation](10-validation-and-operations.md)

## 1. Set up a local safe environment

Use Node.js 24 (at least 24.6, below 25) and the committed npm lockfile. A developer can run the prototype without ONXC credentials, PostgreSQL, hardware keys or real cryptocurrency. Do not copy production secrets into a developer machine. Read the version label before running commands.

```bash
git clone https://github.com/oenexa/oenexa-wallet.git
cd oenexa-wallet
git switch main
node --version
npm ci
npm run typecheck
npm test
npm run build
npm start
```

This starts the default fail-closed server; open another terminal:

```bash
curl -i http://127.0.0.1:8089/health
curl -i http://127.0.0.1:8089/api/health/ready
curl -i http://127.0.0.1:8089/security/status
curl -i http://127.0.0.1:8089/config/assets
curl -i http://127.0.0.1:8089/dashboard/bootstrap
```

Expected 200, 503, 200, 200, 503 respectively. The security status must not claim live readiness or quantum safety. Stop with Ctrl-C. To see *only sample dashboard data* use:

```bash
NODE_ENV=development WALLET_SIMULATION=true npm start
# From a separate terminal:
curl -i 'http://127.0.0.1:8089/dashboard/bootstrap?tab=holding'
```

In this mode readiness can report SIMULATION_ONLY, dashboard returns simulated data, financial POSTs still fail closed, and server binds 127.0.0.1. Do not expose demo service through a reverse proxy or use it to create customer accounts.

Study the exact candidate snapshot independently, without changing your main worktree:

```bash
git fetch origin feature/onxc-testnet-durable-custody
git worktree add --detach ../oenexa-wallet-testnet-review 2a4001e0bbb90f619b6f9786002bb5fc03016458
cd ../oenexa-wallet-testnet-review
npm ci
npm run typecheck
npm test
npm run build
```

The testnet candidate is a historical reference at that SHA; fetching a later branch head doesn't change this pinned checkout. Do not merge the draft merely to run its tests. The candidate adds separate `test:postgres` and `testnet` commands; ordinary npm test excludes DB suite.

## 2. Understand the repository before writing code

```text
oenexa-wallet/
  src/
    domain/               types, events, strict prototype amounts
    application/          compose shared services (memory)
    service/              legacy finance, custody and risk models
    registry/             static asset/network metadata
    security/             PQ approval verification
    http/                 fail-closed routes
    index.ts              library exports, no server side effects
    main.ts               explicit server process
    onxc/                 [candidate] native units, codec, RPC
    custody/              [candidate] external signing contract
    transport/            [candidate] authenticated hybrid TLS
    persistence/          [candidate] PostgreSQL journal and workflows
    testnet/              [candidate] isolated operator CLI
    tests/                unit / invariant / integration tests
      postgres/           [candidate] real disposable DB
  migrations/             [candidate] isolated testnet schema and grants
  scripts/                [candidate] disposable DB test provisioning
  api/v1/                 OpenAPI contract
  events/v1/              event catalogue
  deploy/                 base and overlay Kustomize manifests
  monitoring/             monitoring rule templates
  .github/                CI, change review templates
  docs/
    developer-handbook/   this documentation
```

Reading order for code:

1. domain amount/types/events → understand value/contracts.
2. DoubleEntryLedgerService → see financial posting model.
3. createWalletServices, WalletService, TransactionStateMachine and HTTP → see composition and boundaries.
4. candidate units/transaction/testnetApprovals → exact native protocol and authorized intent.
5. candidate persistence/migration/grants → understand DB invariants and isolation.
6. candidate remoteSigner/verifiedRpc/hybridJsonClient → see external evidence and transport.
7. TestnetSettlement and CLI → understand ordering, retries and crash points.
8. Tests near each behavior → discover what fails and what is not covered.

## 3. Development methodology for later features

```mermaid
flowchart TD
    Req["Requirement + asset/network + actors"] --> Threat["Threat model and trust boundaries"]
    Threat --> Contract["Exact units, protocol and financial invariants"]
    Contract --> Domain["Pure validation / state logic"]
    Domain --> Adapter["External interfaces and authenticated adapters"]
    Adapter --> DB["Durable transactional state if financial"]
    DB --> Orchestrate["Orchestrate authorized irreversible effects"]
    Orchestrate --> Tests["Positive, negative, race and restart tests"]
    Tests --> Review["Peer review + evidence + documentation"]
    Review --> Testnet["Isolated testnet validation"]
    Testnet -. "Gated independently" .-> Prod["Production release"]
```

Before coding, write the invariant in a sentence. Example: “for a specific network/event identity, a finalized deposit can credit exactly once and only its registered owner.” Identify who verifies the fact, who is authorized, the durable idempotency key and what must happen if verification fails.

For a new chain adapter, record native precision, canonical event key (chain ID + actual hash + output/log index where applicable), address format, contract, fee and finality rules from the actual protocol. Add independent evidence verifier; never reuse ONXC native transfer format for another chain. For a new operation, add a versioned intent, explicit legal state transitions, durable unique references and balanced postings. External effects need idempotent retry of persisted identity and re-verification of actual outcome.

Separation guidelines:

- Validate at ingress; use canonical strings/BigInt at domain boundaries; never accept an arbitrary balance adjustment endpoint.
- Keep cryptographic serialization pure and deterministic for a given input; use audited cryptographic libraries, not improvised signatures or encryption.
- Make domain logic testable using dependency interfaces; test external adapter response shapes and authentication separately.
- Use DB transactions for financial state+outbox. Do not hold DB transaction open while waiting on remote chain/KMS in a newly added path; preserve semantics for crash boundaries.
- Keep secrets out of source, tests, logs, examples, environment template and CI output. Test with ephemeral keys only.
- Introduce migrations with explicit version/rollback or roll-forward strategy, backup/restore test, restricted grants and compatibility plan. Financial history must stay immutable; reverse by approved compensating journal.
- Change OpenAPI, event catalogue, diagrams and tests with the implementation. A registry entry is not an implemented settlement adapter.

## 4. Review checklist for a pull request

- [ ] Which snapshot/feature track does this change affect?
- [ ] Explain which authority owns identity, money and external evidence. Is any previously disabled boundary now reachable?
- [ ] Are all changed amounts exact, native network-bound, nonnegative where required? Are debits/credits balanced per asset?
- [ ] What happens on duplicate/conflict/race/restart/partial failure? Show tests.
- [ ] Are approval scope and expiry bound to the exact operation, network and destination? Are signer credentials and least privilege separated?
- [ ] Are database permissions, migration and irreversible operations independently reviewed?
- [ ] Are secrets, PII and actual customer balances excluded from commits and test fixtures?
- [ ] Are docs/API/event contracts truthful? List what is simulation, testnet-only, deployed and unverified.
- [ ] Run typecheck, unit/security tests, build; run isolated PostgreSQL suite if financial persistence changes; record audit and actual CI job results.
- [ ] Do not claim real custody, quantum safety or production readiness based on a test or a model. Obtain release approvals separately.

[Continue to validation and operations](10-validation-and-operations.md).
