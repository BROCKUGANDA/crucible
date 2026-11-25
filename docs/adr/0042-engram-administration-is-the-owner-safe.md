# Engram administration belongs to the Owner Safe

**Status:** Accepted · **Date:** 2026-11-25 · **Code:** `EngramERC1155.sol`, `EngramDistributor.sol`, `script/Deploy.s.sol`

## Context

`EngramDistributor` set `admin = msg.sender`, so the deployer key kept permanent control
of campaign creation and pausing. `Deploy.s.sol` also gave the deployer the Engram
admin and minter roles. ADR-0021 already established that the deployer's key must not
hold owner-only privilege; `CrucibleTrials` takes its owner explicitly and
`Deploy.s.sol` validates `OWNER_SAFE_ADDRESS` as a deployed contract.

## Decision

`EngramDistributor` takes its admin as an explicit constructor argument, immutable as
before. `Deploy.s.sol` passes the validated Owner Safe. `EngramERC1155` still starts
with the deployer as admin so the script can wire the distributor's minter role, then
transfers `DEFAULT_ADMIN_ROLE` to the Owner Safe and revokes the deployer's
`DEFAULT_ADMIN_ROLE` and `MINTER_ROLE` in the same transaction sequence. After
deployment the deployer key holds no Engram privilege.

The `budget` field is the maximum summed token amount claimed across a campaign, not
a maximum number of claims; the comment now says so. No accounting behaviour changed.

## Consequences

- Campaign creation and pausing are Owner Safe operations after deployment.
- The distributor stays non-upgradeable; its admin cannot be changed after construction.
  Replacing it means deploying a new distributor and pointing the keeper at it.
- `testOnlyAdminCreatesOrPausesCampaigns` proves that both a stranger and the deployer
  are refused, so the explicit-admin path is measured rather than asserted.
