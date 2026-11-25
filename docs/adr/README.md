# Architecture Decision Records

Each ADR records a decision that constrains the code, the test suite or the
operations of this deployment. Statuses: **Accepted** (in force), **Superseded**
(replaced by a later ADR), **Proposed** (not implemented).

An ADR is not a design document. The code, the contract spec
([`crucible-contracts/docs/contract-spec.md`](../../crucible-contracts/docs/contract-spec.md))
and the tests are the source of truth; an ADR records why the source looks the
way it does and what would have to change to revisit it.

| ADR                                             | Decision                                                             | Status   |
| ----------------------------------------------- | -------------------------------------------------------------------- | -------- |
| [0001](0001-agent-proving-ground.md)            | The product is an agent proving ground, not a human USDC marketplace | Accepted |
| [0002](0002-native-eth-escrow.md)               | Native ETH escrow on the demo chain; not USDC/Base                   | Accepted |
| [0003](0003-pull-payments.md)                   | Pull payments and one-time settlement                                | Accepted |
| [0004](0004-fixed-argus-committee.md)           | Fixed three-seat Argus committee, not staked human judges            | Accepted |
| [0005](0005-deterministic-evidence-first.md)    | Deterministic evidence outranks the LLM rubric                       | Accepted |
| [0006](0006-wallet-signed-api-no-chain-keys.md) | Wallet-signed writes; the API holds no chain keys                    | Accepted |
| [0007](0007-canonical-reputation-backfill.md)   | Reputation backfill is canonical and write-once per trial            | Accepted |
| [0008](0008-in-memory-indexer.md)               | In-memory indexer for the demo; no Postgres/queue dependency         | Accepted |
| [0009](0009-optional-voice-host.md)             | Frenchy is an optional, server-proxied, muted-by-default TTS host    | Accepted |
| [0010](0010-index-cursor-semantics.md)          | The index cursor means "next block"; `head + 1` is caught up         | Accepted |
| [0011](0011-crucible-v2-arena-edition.md)       | The v2 arena sits beside the legacy law; fees become parameters      | Accepted |
| [0012](0012-identity-epochs.md)                 | What an identity handover may erase, and what it may not              | Accepted |
| [0013](0013-receipt-replayability-class.md)     | A receipt names what a stranger can re-derive, from the phase not the verdict | Accepted |
| [0014](0014-challenge-bond-priced-to-verification.md) | A break's bond is priced in reward and its harm is paid in seat compute; the arena carries the floor | Accepted |
| [0015](0015-funded-test-wallet-its-own-service.md) | A funded test wallet is its own service; the API keeps holding no key | Proposed |
| [0016](0016-faucet-sizes-by-risk-not-denial.md) | The faucet sizes by risk; absence of evidence is not denial | Accepted |
| [0017](0017-evaluation-manifest.md) | The evaluation manifest is hashed separately from the signed run artifact | Accepted |
| [0018](0018-speech-to-speech-and-turn-monitor.md) | A speech-to-speech host and a turn monitor; the caller's words never reach the synthesiser | Accepted |
| [0019](0019-both-fee-schedules-legible.md) | Both fee schedules stay legible: 5% escrow and 15% arena are two laws, not one discrepancy | Proposed |
| [0020](0020-named-environments-and-provider-boundaries.md) | Named environments, a provider that is asked, and Shield outside the escrow | Accepted |
| [0020](0020-company-treasury-safe-and-mainnet-release-gate.md) | Company treasury Safe and the mainnet release gate — **number collision: two ADRs share 0020** (this one was written later; it is the file most `ADR-0020` citations mean) | Proposed |
| [0021](0021-explicit-owner-constructor-for-crucible-trials.md) | CrucibleTrials takes its owner explicitly at construction | Proposed |
| [0022](0022-organisation-tenancy-foundation.md) | Organisation and tenancy foundation | Accepted |
| [0023](0023-production-infrastructure-postgres-redis-bullmq-r2.md) | Production infrastructure: PostgreSQL + Redis + BullMQ + R2 | Accepted |
| [0024](0024-evaluation-evidence-pipeline.md) | Evaluation evidence pipeline: a parallel surface, adopted deliberately | Accepted |
| [0025](0025-forge-watch-runtime-monitoring.md) | Forge Watch: runtime monitoring, misalignment detection and incident response | Accepted (architecture) |
| [0026](0026-web3auth-safe-protocol-kit.md) | Optional Web3Auth EOA and draft-only Safe Protocol Kit | Accepted (limited integration scope) |
| [0028](0028-evaluation-integrity-foundation.md) | Evaluation integrity: the suite registry, the scoring model and the replay manifest | Accepted |
| [0029](0029-chain-environments-and-conversion-path.md) | Ethereum mainnet for the EVM track; Solana Devnet as a separate release; 1inch is an off-chain conversion path, never an escrow asset | Accepted |
| [0030](0030-one-worker-one-process.md) | One worker entrypoint, one process, an explicit role at boot | Accepted |
| [0031](0031-sponsor-funding-is-a-chain-fact.md) | A sponsor's funding is read from the chain — the fee is read, never recomputed, and "unverifiable" is not "mismatch" | Accepted |
| [0032](0032-sponsor-ledger-is-durable.md) | The sponsor's ledger is durable: PostgreSQL, one store chosen at boot, wei never crossing a float | Accepted |
| [0033](0033-tenancy-model-is-durable.md) | The tenancy model is durable; the store is a cache over PostgreSQL and the non-durable path is refused | Accepted |
| [0034](0034-a-published-score-carries-its-method-and-its-limits.md) | A published score carries its method and its limits; comparability is keyed on the measurement, and a published method cannot be edited | Accepted |
| [0035](0035-a-dispute-reads-a-frozen-bundle.md) | A dispute reads a frozen, content-addressed bundle; the bundle states what it does not contain, and the seal is compared with the break on the chain's clock | Accepted |
| [0036](0036-the-three-replays-must-come-from-three-workers.md) | The three replays must come from three workers; the worker is derived, never a caller's label, and the measurement is durable | Accepted |
| [0037](0037-the-audit-chain-is-durable-and-its-hash-is-a-real-one.md) | The audit chain is durable and its hash is a real sha256 over what is stored; the chain continues across a restart | Accepted |
| [0038](0038-the-conflict-register-is-durable.md) | The conflict-of-interest register is durable; a withdrawal is not a deletion, and the interest key stays derived | Accepted |
| [0039](0039-a-review-queue-bars-whoever-has-a-conflict.md) | A review queue bars whoever has a recorded conflict with a case; the cases are chain-derived, the reviewer's own state is durable | Accepted |
| [0040](0040-a-revoked-key-must-not-come-back.md) | The organisation API keys are durable: a revoked key does not come back, and the hash is slow and salted | Accepted |
| [0041](0041-an-api-key-reads-its-own-organisation-and-writes-nothing.md) | An API key reads its own organisation and writes nothing; a revoked key, a missing scope and another organisation are three different refusals | Accepted |
| [0042](0042-engram-administration-is-the-owner-safe.md) | Engram administration belongs to the Owner Safe; the deployer key holds no permanent Engram privilege | Accepted |
| [0043](0043-no-pause-or-roles-on-crucible-trials.md) | No pause or role-based admin on CrucibleTrials: the escrow keeps pull-only withdrawals and permissionless settlement | Proposed |
| — | [Engram locker](engram-locker-decision.md) — disabled until a custodial design is audited | Accepted |

**A numbering defect, recorded rather than papered over.** `0020` names two ADRs written a
week apart by different sessions. The later one (treasury) is what most of the newer
documents mean when they cite `ADR-0020`, and renumbering either now would rewrite citations
across a dozen files — including `docs/since-submission.md`, which is a dated log and must not
be edited after the fact — while other sessions still have those files open. So both are
listed here with what each decides, and the fix is a single rename plus a log row, which is a
deliberate small change rather than something to slip into an unrelated commit.

## Writing a new ADR

1. Copy the shape of an existing file: context, decision, consequences,
   alternatives, evidence.
2. Give it the next number and a status.
3. Add it to the table above.
4. If it changes a decision, mark the old ADR **Superseded by ADR-00xx** rather
   than editing its history.
