# No pause or role-based admin on CrucibleTrials

**Status:** Proposed (2026-11-25; not implemented) · **Decides:** whether to accept the pasted mainnet plan's suggestion to add `Pausable` and role-based administration to the escrow.

## Context

The external OpenZeppelin plan recommends `Pausable`, `AccessControl` and `Ownable2Step` across the protocol, naming `CrucibleTrials` first. Those are sound primitives, but adding them to the escrow is not a library upgrade: it changes who can stop withdrawals and settlement.

ADR-0021 already decided the escrow's authority shape. It records that the owner exists only to set or unset the optional reputation bridge and identity registry, that the owner cannot withdraw escrow or alter a trial, and that the change explicitly **does not** add ownership transfer, upgradeability, pause, a treasury setter, a withdrawal recipient or a privileged settler. ADR-0003 records that payouts are pull-only; ADR-0002/0003 and `test/Invariants.t.sol:170` hold the conservation invariant as an exact equality.

## Decision

Do not add `Pausable`, a role-based admin or a privileged settler to `CrucibleTrials` in this program. The constructor owner stays explicit and limited, as ADR-0021 specifies.

The reasons are specific to the escrow, not a general objection to the primitives:

- A pause on `withdraw()` would let an administrator freeze a beneficiary's own credited ETH. That is a new authority over user funds, and it is the opposite of the pull-payment guarantee.
- A pause on permissionless `finalize`/`reclaimExpired` would replace a revert that currently *is* the idempotency guarantee with a governance action, reintroducing a privileged gate the design deliberately removed.
- `settleBatch` and the Argus path already have bounded, tested settlement. Rewriting them around roles would change money behaviour for no defect that has been demonstrated in this tree.

The `nonReentrant` guard on `withdraw()` and the checks-effects-interactions ordering are the relevant protections and are already present and tested.

## Consequences

- No contract change. No new ADR is needed to keep the current behaviour; this record exists so the suggestion is not silently adopted later.
- If a pause is genuinely required, it must come with a new ADR that names the exact entry points, states that withdrawals and settlement are never pausable, defines who may pause and for how long, and passes the full invariant, fuzz and fork gates plus independent review.
- `AccessControl` remains appropriate for the Engram token and distributor (ADR-0042), where the privileges are metadata, minting and campaigns rather than escrowed ETH.

## What would reopen this

A demonstrated defect in settlement or withdrawal that cannot be fixed without an administrative stop, together with an accepted successor to ADR-0021 and an independent security review. A recommendation in an external plan is not that defect.
