# State of `packages/core` before the rewrite

Reviewed on 2026-12-01 at commit `29e4dc1`. Where the evidence column says "reproduced", the behaviour was run against the contracts. The rest was read from the code.

This document describes the contracts as they were at that commit. They have since been removed from the repo, and their source and tests are in the git history. What replaced them is described in [target-design.md](target-design.md). The new wrapped token reuses the name FluentToken; everything below is about the old one.

## What existed

Three contracts, each behind its own UUPS proxy. The layout resembles Superfluid's (a host, a wrapper token, sentinels), with payments in fixed steps instead of a continuous stream. That is an observation from the naming; nothing in the repo states it.

| Contract | Role |
| --- | --- |
| FluentToken | Wraps one ERC-20 one-to-one. Holders deposit and withdraw freely. Only the host may call `transact` and `transactFor`, which move balances without an allowance. |
| FluentProvider | Registry of providers and what they sell. |
| FluentHost | Holds subscriptions and charges them. |

The code's names for the terms in the [README](README.md#terms):

| In the code | Meaning |
| --- | --- |
| Channel | A subscription. Its id is the hash of provider and account, so an account has one per provider. |
| Bucket | A tier: a name plus an interval (daily, weekly, monthly, quarterly or annually). |
| Endpoint | The price of one bucket in one token. |
| Router | An old name for the host. It survives in `onlyRouter` and `__FluentRoutable_init`. |

## How a payment moves

1. The subscriber approves the underlying token and deposits it into FluentToken, receiving the wrapped token.
2. `openChannel(provider, endpoint)` charges the first period at once. The provider's owner receives 92% and 8% is burned.
3. From one grace period before the paid period ends, anyone may call `processChannel(id)`. The subscriber pays the price again, 92% to the provider and 8% burned, plus a reward to the caller. The reward climbs in a straight line from `minReward` when the grace period opens to `maxReward` when the period ends. The paid period then moves forward by one interval.
4. `closeChannel(id)` lets the subscriber stop. There is no refund.

Burned fees stay in the wrapper as underlying tokens that no wrapped token claims. `totalFeed()` reports the amount.

The 8% is a compile-time constant. The grace period and the two reward rates are set once in `initialize` and have no setters. The tests use one hour, 1% and 5%.

## Gas

Measured on the Hardhat network with the repo's compiler settings: solc 0.8.27, IR pipeline, optimizer at 200 runs. The optimizer was switched on the same day; without it the 120,600 row below was 143,719.

| Operation | Gas |
| --- | --- |
| Normal ERC-20 transfer (OpenZeppelin, recipient already holds the token) | 34,228 |
| The same transfer through a FluentToken proxy | 39,428 |
| `processChannel`, daily interval | 103,500 |
| `processChannel`, monthly interval | 106,971 |
| `processChannel`, first reward ever paid to that sentinel | 120,600 |
| `openChannel` | 144,782 |
| `closeChannel` | 29,541 |
| `approve`, then `depositFor` | 46,004, then 103,526 |

Where the 103,500 of a renewal goes:

| Cost | Gas | What it is |
| --- | --- | --- |
| Transaction base and calldata | 21,576 | Paid by every transaction. |
| 20 first-time storage reads | 42,000 | Three proxy implementation addresses, four host settings, two channel slots, six registry slots, the token's host address, three balances and the total supply. |
| 5 storage writes | 14,500 | The channel's expiry, three balances and the total supply. |
| Crossing between contracts | 13,103 | Six addresses are touched: three proxies and three implementations. |
| 3 `Transfer` events | 5,268 | Reward, payment and burn. |
| Everything else | 7,053 | Arithmetic, hashing, argument encoding. |

A normal transfer makes two storage reads, two writes and one event, and crosses no contract boundary.

Tuning this layout in place would not reach the target. Turning the host's settings and the token's host address into constants and packing the registry into two slots removes nine reads, which gives about 85,000. Folding the registry into the host as well gives about 77,000. These two figures are estimates from the trace, not measurements.

## Defects

| Defect | Effect | Evidence |
| --- | --- | --- |
| `_authorizeUpgrade` is empty in all three contracts, and `onlyDAO` has no body | Anyone can replace the code, and so take every deposit. | Reproduced: an unrelated account upgraded each contract. |
| A provider can change an endpoint's price at any time | The next renewal charges the new price, whatever it is. | Reproduced: one renewal took a balance from 9.0 to 1 wei. |
| The reward is not capped after the period ends | It keeps climbing the later the renewal is sent. | Reproduced: one day late on a daily plan, the reward was 1.01 on a payment of 1.0. |
| Missed periods are charged one after another | A subscriber who refills late pays for time without service, each charge with an inflated reward. | Reproduced: three days late, 6.03 was charged for three periods of 1.0. |
| The subscriber pays the reward on top of the price | The intent is that the fee pays the sentinel. The `discount` variable in `ChannelUtils.process` that would do this is never set. | The existing test "Should pay the minimum reward at the start of the grace period" asserts it. |
| Nothing can withdraw the burned fees | Protocol income is stuck in each wrapper. OpenZeppelin's internal `_recover` would release it but is not exposed. | Read from the code. |
| Host and provider emit no events | A sentinel cannot discover channels or learn when they are due. | Reproduced: their ABIs contain only `Initialized` and `Upgraded`. |
| A renewal reverts when the subscriber is short | The channel is never closed or marked, and the sentinel pays for the failed transaction. | Reproduced. |
| `closeProvider` deletes the tag lists but not the mappings behind them | Re-opening the same name with the same bucket reverts. With other buckets it succeeds and the old endpoints still answer. | Reproduced. |
| Removing a bucket leaves its endpoints in place | Renewals on those endpoints revert. | Read from the code. |
| Calendar months clamp to the last day of a short month and never recover | A subscription from Jan 31 renews on Feb 28, then on Mar 28. | Reproduced. |
| Implementations can be initialised by anyone | No constructor calls `_disableInitializers()`. | Read from the code. |
| An endpoint accepts any token address, and the host calls that token before writing the channel | The host calls a contract the provider chose while its own state is out of date. No way to take funds through this was found, because FluentToken has no callbacks and only real FluentTokens hold balances. | Read from the code. |

Smaller points:

- `IFluentProvider.getTransaction` is not marked `view`.
- All three contracts import `hardhat/console.sol`.
- Dead code: `String.sol`, `ChannelUtils.isExpired`, the `Provider.id` field (written, never read), the commented-out halves of `Provider.sol` and `DateTime.sol`, and most of the OpenZeppelin imports.

## What does not exist

- **Token factory.** `FluentTokenFactory.sol` is commented out from top to bottom. Its interface mentions a whitelist of official wrappers, which nothing enforces.
- **Governance.** `IFluentDao` is an empty interface and `packages/governance` has no contracts.
- **Sentinel and website.** `services/sentinel` and `services/website` are empty folders.
- **Anything zero-knowledge.** No verifier, no proof input, no state root.
- **Tier changes.** A subscriber who wants another bucket has to close the channel and open a new one.
- **Deployment.** No scripts, no network configuration, no deployment records, no CI.

## Tests

44 tests pass. They cover the normal paths of the three contracts. They do not cover upgrade permissions, late renewals, renewals without funds, price changes under a live subscription, or re-opening a provider.
