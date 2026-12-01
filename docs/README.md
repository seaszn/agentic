# Fluent

Fluent is an on-chain subscription system. A buyer deposits a token once, picks a plan from a seller, and is charged every period without signing again. Renewals are sent by sentinels: bots that earn part of the fee for sending them. The aim is to replace hosted subscription platforms such as Whop.

This folder records a review of `packages/core` made on 2026-12-01, the decisions taken after it, and the work that remains.

| Document | What it covers |
| --- | --- |
| [current-state.md](current-state.md) | What the old contracts (FluentHost, FluentProvider, FluentToken) did before the rewrite, their measured gas, and the defects found. |
| [target-design.md](target-design.md) | The contracts that replace them, and how they meet the gas target. |

## The short version

- A renewal on the old contracts cost 103,500 gas, three times a normal ERC-20 transfer (34,228).
- The cost came from the structure: three contracts behind three proxies, and 20 first-time storage reads per renewal.
- The rewrite is a host, [Fluent.sol](../packages/core/contracts/Fluent.sol), a factory, [FluentTokenFactory.sol](../packages/core/contracts/FluentTokenFactory.sol), and one wrapped token per underlying token, [FluentToken.sol](../packages/core/contracts/FluentToken.sol), that holds the balances and runs the subscriptions paid in it.
- A lone renewal now costs about 62,600 gas and a batched one about 17,000. In a batch of three or more, each renewal costs less than a transfer.
- The old contracts were not safe to deploy and have been removed. They remain in the git history.
- The new contracts are tested, but not audited and not deployed. The sentinel service, the seller tooling and governance are empty.

## Terms

| Term | Meaning |
| --- | --- |
| Host | The contract that holds who governs, the settings and the providers. |
| Factory | The contract that creates the wrapped tokens and keeps them on the host's settings and on one version of the code. |
| Wrapped token | A token that holds another token, or ETH, one-to-one, the way WETH holds ETH. Subscriptions are paid in it, and it shows in a wallet. |
| Provider | A seller. Owns plans and receives the payments. |
| Plan | One tier, for one period, in one token, at one price. A tier sold in USDC and USDT is two plans, each with its own price. |
| Subscription | One account's standing agreement with one provider, on one plan. |
| Period | The time one payment covers. A tier has one of five: daily, weekly, monthly, quarterly or annually, counted as 1, 7, 30, 90 or 365 days. |
| Renewal | The payment that starts the next period. |
| Sentinel | Whoever sends renewals. Paid a reward out of the fee. |
| Grace period | The time before a period ends during which its renewal may already be sent. |
| Retry window | The time after a period ends during which a missed renewal may still be collected. |
| Fee | The share of each payment the provider does not receive. It is split between the sentinel and the protocol. |
| Timelock | A contract that makes every upgrade and settings change wait a fixed time before it applies. |
| Guardian | A key that can pause deposits, subscribing and renewals, and nothing else. |

The old contracts used other names for some of these; [current-state.md](current-state.md) maps them.

## Decisions

Taken with the project owner on 2026-12-01.

| # | Question | Decision |
| --- | --- | --- |
| 1 | What "stepped" means | Both things: a fixed charge per period, and tiers a subscriber can move between. |
| 2 | Zero-knowledge proofs | Not now. Sentinels renew many subscriptions in one ordinary transaction. |
| 3 | Who pays the sentinel | The fee does. The subscriber pays exactly the plan price. |
| 4 | Chain | Ethereum mainnet. |
| 5 | Price changes | The price is locked when subscribing. A new price is a new plan that subscribers opt into. |
| 6 | Missed payment | Collectable during a retry window after the period ends, then the subscription closes. Never more than one period is charged. |
| 7 | Where renewals draw from | One pre-funded balance per token, shared by all of a user's subscriptions in that token. |
| 8 | Wrapped token | One wrapped ERC-20 per underlying token, and one for ETH, that works as WETH: deposit and withdraw one-to-one, visible in the wallet, transferable. This replaced a balance kept inside one contract, which was built first, and costs about 2,500 gas more per renewal. |
| 9 | Structure | A host, a token factory and one wrapped token per underlying token. The host holds the settings and the providers, the factory creates the tokens, and each token runs the subscriptions paid in it. They replace the old host, provider registry and token. Nothing was deployed, so there is no migration. |
| 10 | Who may be a sentinel | Anyone. The team runs the first one. |
| 11 | Switching tier | One subscription per provider in each token. An upgrade applies at once and charges the price difference for the time left. A downgrade applies at the next renewal. No refunds. |
| 12 | Period length | A tier keeps one of the five intervals of the old code: daily, weekly, monthly, quarterly or annually. They are fixed lengths of 1, 7, 30, 90 and 365 days. No calendar months. |
| 13 | Upgrades | The host, the factory and every token stay upgradeable, each behind a proxy. Upgrades go only through a timelock (48 hours to start) controlled by a multisig, and a token is upgraded by the factory only. A guardian key can pause deposits, subscribing and renewals in every token; it cannot upgrade or move money. Withdrawing, transferring and cancelling cannot be paused. |
| 14 | Settings | Fee and timing are global settings, not terms of each plan. They change only through the timelock and within limits written in the code: a maximum fee, a reward no larger than the fee, and a grace period and retry window that are shares of the plan's period, each under half of it. |
| 15 | Protocol income | The fee is 8%. The sentinel's reward starts at zero and takes at most 5% of the price, so the protocol keeps at least 3% of every renewal. First payments and tier upgrades pay the whole fee to the protocol. The team's own sentinel renews as soon as the reward covers its gas. |
| 16 | Small plans | A minimum plan price per token, checked when a plan is published. Cheaper products use a longer period. |
| 17 | Time resolution | Seconds. A subscription starts at the second it is opened, and each renewal moves its paid-until time forward by exactly one period. The grace period and the retry window are exact to the second as well. No date is rounded to an hour, a day or a shared grid. |
| 18 | Reading a balance | Live at all times: a read returns the exact amount at that moment, in the token's smallest unit. A balance is a stored amount that every payment changes in the same transaction. Nothing is settled later or in groups. |
| 19 | Tokens | A provider can sell the same tier in several tokens, each with its own price, as the old endpoints allowed. Each token is its own plan. A subscriber picks one and pays from their balance of that token. |
| 20 | Storage layout | A slot per subscription, and a balance that is a full 256-bit number, so that ETH and other tokens with 18 decimals work without a limit. The cheaper layout that keeps subscriptions next to the balance was measured and not chosen, because it caps an account's balance and its number of subscriptions. |

## Open questions

These were not asked, or were settled in shape only. The design assumes the first answer listed until someone decides otherwise.

1. **One event per batch.** Assumed: one renewal event per renewal. Listing the renewed accounts in one event per batch instead would save an estimated 1,400 gas per renewal. Each payment already shows as a token transfer that can be searched by account, so little is lost. It can be changed later without touching storage.
2. **The values behind decisions 13 to 16.** Not set: the maximum fee, the grace period and retry window as shares of the period, and each token's minimum plan price. The host takes 10% as the maximum fee for now, and the tests use 10% of the period for both windows. The grace period also decides how many renewals fit in one batch. The rule of thumb for the minimum price is in [target-design.md](target-design.md#mainnet-economics).
3. **A long pause.** Assumed: only governance lifts a pause, which takes at least the timelock's wait. Subscriptions that fall due meanwhile and pass their retry window lapse, and their subscribers have to subscribe again.
4. **Retiring a plan.** Assumed: it closes the plan to new subscribers, and the subscribers it has keep renewing at the price they agreed to.
5. **Where the protocol's share goes.** Assumed: a treasury address that governance names. Anyone can trigger the transfer of the collected fees to it. They arrive as wrapped tokens.
6. **Which tokens.** Assumed: governance creates a wrapped token for each token it allows, and one for ETH. A deposit mints the amount that actually arrives, which covers a transfer fee such as the one USDT has switched off today. A token whose balances change by themselves would break the one-to-one backing and must not be allowed.
7. **Cancelling mid-period.** Assumed: no refund, access until the period ends. A cancelled subscription cannot be resumed; the subscriber subscribes again once the period is over.
8. **Switching between plans with different periods or tokens**, for example monthly to annual, or USDC to USDT. Not designed yet.
9. **Licence.** The source files carry MIT and BUSL-1.1 headers, and the root `package.json` says UNLICENSED.

## What remains

In order. Each step depends on the one before it unless noted.

1. **Settle the open questions** above that change behaviour (1 to 8). The contracts follow the assumed answers; they change where a decision differs.
2. **Finish the contracts.** [Fluent.sol](../packages/core/contracts/Fluent.sol), [FluentTokenFactory.sol](../packages/core/contracts/FluentTokenFactory.sol) and [FluentToken.sol](../packages/core/contracts/FluentToken.sol) implement the design and emit an event for everything a sentinel or a seller has to follow. Still to do, if they turn out to be needed: renewing several plans in one transaction, and wrapping and subscribing in one transaction.
3. **Extend the tests.** [Fluent.test.ts](../packages/core/test/Fluent.test.ts), [FluentTokenFactory.test.ts](../packages/core/test/FluentTokenFactory.test.ts) and [FluentToken.test.ts](../packages/core/test/FluentToken.test.ts) have one test per rule, a random walk of 300 steps that checks a token always holds exactly what it owes and stays backed one-to-one, gas ceilings for a renewal, and the storage checks of the OpenZeppelin upgrades plugin. Still to do: an underlying token that calls back into the wrapped token during a transfer, and a fuzzer that runs far more steps than the one walk.
4. **Governance.** Set up what decision 13 describes: the timelock, the multisig behind it and the guardian key. `packages/governance` has no contracts.
5. **Sentinel service.** `services/sentinel` is an empty folder. It has to follow the events, group due subscriptions by plan, leave out the ones whose reward does not cover gas, and send the batches.
6. **Seller side.** `services/website` is an empty folder. Sellers need an access check their backend can call, a checkout that deposits and subscribes in one transaction, and the integrations they get from Whop today.
7. **Ship.** Deployment scripts, a testnet run together with the sentinel, an external audit, then mainnet. None of these exist, and there is no CI.

Housekeeping that can be done at any time:

- `pnpm compile` at the root fails: `turbo.json` defines no `compile` task.
- The Cargo workspace does not load. It lists `crates/*`, which does not exist, and its comments describe another project.
- `@chainlink/contracts` and `@nomicfoundation/hardhat-foundry` are installed and unused.
- The `0.8.4` compiler entry in `hardhat.config.ts` is unused; every file compiles with 0.8.27.
