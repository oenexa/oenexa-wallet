# 12 — Architectural decisions, glossary and maintenance

[Handbook index](README.md) · [Previous: quality and roadmap](11-quality-and-roadmap.md)

The records below retrospectively summarize actual engineering decisions evident in the reviewed changes. They are not claims of formal approval meetings that were not documented.

| Decision | Context | Choice and consequences |
| --- | --- | --- |
| ADR-01 — Fail closed | Unsafe unauthenticated money routes | Disable financial HTTP and distinguish local demo; prevents accidental use at cost of client compatibility |
| ADR-02 — Shared in-memory ledger | Competing simulated balances and floats | Compose one exact-amount ledger for legacy services; improves prototype consistency, not durability |
| ADR-03 — Do not fake custody | Fake addresses, key shares, hashes and signatures | Demo identifiers, real role signatures, no pretend transaction; real custody explicitly gated |
| ADR-04 — Separate testnet persistence | Need real transactional integrity without exposing prototype or customer assets | Isolated PostgreSQL schema/CLI, no demo import; more separation until official migration |
| ADR-05 — Conservative transactional lock | Risk of competing holds and balance races | Global transactional advisory lock + deferred constraints; favors correctness over throughput; production scaling evidence required |
| ADR-06 — External signer and two independent approvals | Wallet should not store a spending key or treat strings as approvals | KMS contract, public-key verification, signed intent; availability/provenance depends on provider; dual approvals not MPC |
| ADR-07 — Native PQ signature + hybrid transport | Original crypto claims not grounded | Node native ML-DSA-65 and X25519MLKEM768 for testnet; actual peer/validator/attestation needed |
| ADR-08 — Dual canonical RPC evidence | Caller-supplied confirmation counts untrusted | Two authenticated configured hosts agree; availability sacrificed if disagreement, actual independence unverified |
| ADR-09 — Persist before broadcast | Crash may make chain outcome unknown | Exact signed bytes/hash stored; retry identical bytes and preserve hold, no blind replacement |
| ADR-10 — Atomic outbox | Publishing before commit can produce false financial events | Write immutable event with testnet journal; durable relay not built |
| ADR-11 — Keep production gates explicit | Green build cannot prove external infrastructure | Stage 2 kept draft; real endpoints, custody proof, testnet and audit required |

## Future ADR template

Create a new numbered decision when changing a money invariant, trust boundary, protocol, data model or deployment policy. Store it separately in the handbook or a dedicated ADR directory. Include:

- Date/status (proposed, accepted, superseded or rejected); decision owner and affected branch/commit.
- Context, problem and requirements; identify source of truth and trust assumptions.
- Alternatives and their trade-offs, specifically correctness, security, operational failure, cost and performance.
- Decision, rejected alternatives and reason.
- Consequences and migration/rollback/roll-forward strategy, including customer safety and how to recover from unknown external outcomes.
- Tests, acceptance criteria, reviewer identities/roles, evidence links and unresolved risks.
- Related decisions and affected diagrams/contracts.

Never mark a proposed design implemented without an inspectable commit and test evidence. Keep documentation and code in sync in the same reviewed changes.

## Glossary

| Term | Definition |
| --- | --- |
| ACID | Database atomicity, consistency, isolation and durability; target properties of financial transactions |
| Available / held | Distinct customer liabilities; held is reserved, included in total |
| Canonical block | Block recognized by chain's current truth; finality policy and reorg handling must be validated |
| Compensation | New approved journal reversing or correcting earlier accounting without mutating immutable history |
| Custody | Control of spending keys/assets on behalf of owners; requires evidence beyond database records |
| Genesis | Chain's initial block identity; useful in authenticating intended network along with chain ID |
| HSM / KMS | Hardware security module / key management service; may be used for protected signing, but provider evidence required |
| IAM / MFA | Identity and access management / multifactor authentication |
| Idempotency | Repeat exactly the same logical operation without repeating financial effects; conflicting content must fail |
| Journal / posting | Accounting action and individual debit/credit legs |
| KYC / KYT | Identity due diligence / transaction monitoring; require qualified actual integrations |
| ML-DSA | NIST FIPS 204 module-lattice digital signature algorithm |
| ML-KEM | NIST FIPS 203 module-lattice key encapsulation algorithm |
| MPC / threshold signing | Distributed computation over secret shares; actual threshold signing must not rely on reconstructing the full private key by a participant |
| mTLS | Both peers authenticate using TLS certificates; scoped bearer authorization is separate |
| Native unit | Smallest chain denomination, e.g. nano-ONXC (10^-9 ONXC) |
| Nonce | Per-signer transaction sequence/replay value used by native chain |
| Outbox | Event persisted in same transaction as domain change; delivery service separate |
| PoR | Proof of reserves; liability Merkle inclusion is only a part of independent asset/liability evidence |
| PQ / quantum resistance | Design and algorithms intended to resist known quantum attacks; scope and implementation must be validated |
| Reorg | Change to chain canonical history; may invalidate previously observed settlement |
| Reserve | Ledger asset account or actual custody inventory, depending on context; not interchangeable |
| RPC | Remote procedure call to node/service |
| Settlement | Matching final externally evidenced transfer and committed accounting |
| Testnet | Isolated nonproduction network with test assets; never use customer funds |

## Source and standards index

- [Original Git repository](https://github.com/oenexa/oenexa-wallet/tree/f58cd0dd3dced352bfb896ffc20f7e62a1ea9bee), [initial commit](https://github.com/oenexa/oenexa-wallet/commit/8c69f37562137921ebdaba3efa642d6dde4bf12f).
- [PR #1](https://github.com/oenexa/oenexa-wallet/pull/1), [merged source](https://github.com/oenexa/oenexa-wallet/tree/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9), [merged security review](https://github.com/oenexa/oenexa-wallet/blob/b9cf9f22b92ed38cb80c991ea50f93d1e5a023b9/docs/SECURITY_REVIEW.md).
- [PR #2](https://github.com/oenexa/oenexa-wallet/pull/2), [candidate source](https://github.com/oenexa/oenexa-wallet/tree/2a4001e0bbb90f619b6f9786002bb5fc03016458), [candidate CI](https://github.com/oenexa/oenexa-wallet/actions/runs/52397366869), [operator runbook](https://github.com/oenexa/oenexa-wallet/blob/2a4001e0bbb90f619b6f9786002bb5fc03016458/docs/TESTNET_VALIDATION.md).
- [Pinned ONXC node source](https://github.com/oenexa/oenexa-node/tree/498e978839c0fa0cc282a86f78212e572a5e7dc5) (protocol compatibility reviewed in source, not a deployment claim).
- [NIST FIPS 203](https://csrc.nist.gov/pubs/fips/203/final), [NIST FIPS 204](https://csrc.nist.gov/pubs/fips/204/final).
- [Node.js 24 crypto API](https://nodejs.org/docs/latest-v24.x/api/crypto.html), [PostgreSQL 17 administration functions](https://www.postgresql.org/docs/17/functions-admin.html), [PostgreSQL 17 explicit locking](https://www.postgresql.org/docs/17/explicit-locking.html).

**Maintainer reminder:** when a future developer opens this handbook, the snapshot may be historical. First query the live repository history and review open PRs, then re-check deployment, tests, network, custody, audit and financial evidence before making readiness assertions. This document is a source-based explanation and development guide, not an operational authorization.

[Return to handbook index](README.md).
