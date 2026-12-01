# Fluent

Fluent is an on-chain subscription system. A buyer deposits a token once, picks a plan from a seller, and is charged every period without signing again. Renewals are sent by sentinels: bots that earn part of the fee for sending them. The aim is to replace hosted subscription platforms such as Whop.

This folder records a review of `packages/core` made on 2026-12-01, the decisions taken after it, and the work that remains.

| Document | What it covers |
| --- | --- |
| [current-state.md](current-state.md) | What the code does today, its measured gas, and the defects found. |
| [target-design.md](target-design.md) | The single contract that replaces it, and how it meets the gas target. |

## The short version

- A renewal costs 103,500 gas today, three times a normal ERC-20 transfer (34,228).
- The cost comes from the structure: three contracts behind three proxies, and 20 first-time storage reads per renewal.
- One contract brings a lone renewal to about 47,000 gas and a batched one to about 14,000. In a batch of three or more, each renewal costs less than a transfer.
- The current contracts are not safe to deploy. Anyone can upgrade them, and a provider can drain a subscriber by raising the price.
- Only the contracts exist. The sentinel service, the seller tooling and governance are empty.

## Terms

| Term | Meaning |
| --- | --- |
| Provider | A seller. Owns plans and receives the payments. |
| Plan | One tier at one price per period, in one token. |
| Subscription | One account's standing agreement with one provider, on one plan. |
| Period | The time one payment covers: 1, 7, 30, 90 or 365 days. |
| Renewal | The payment that starts the next period. |
| Sentinel | Whoever sends renewals. Paid a reward out of the fee. |
| Grace period | The time before a period ends during which its renewal may already be sent. |
| Retry window | The time after a period ends during which a missed renewal may still be collected. |
| Fee | The share of each payment the provider does not receive. It is split between the sentinel and the protocol. |

The current code uses other names for some of these; [current-state.md](current-state.md) maps them.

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
| 7 | Where renewals draw from | One pre-funded balance per token, shared by all of a user's subscriptions. |
| 8 | Wrapped token | Not an ERC-20. A balance inside the contract. |
| 9 | Structure | One contract replaces host, provider and token. Nothing is deployed, so there is no migration. |
| 10 | Who may be a sentinel | Anyone. The team runs the first one. |
| 11 | Switching tier | One subscription per provider. An upgrade applies at once and charges the price difference for the time left. A downgrade applies at the next renewal. No refunds. |
| 12 | Period length | Fixed: 1, 7, 30, 90 or 365 days. No calendar months. |

## Open questions

These were not asked. The design assumes the first answer listed until someone decides otherwise.

1. **Small plans on mainnet.** A sentinel only renews when the reward covers its gas. At the prices in `hardhat.config.ts` (20 gwei, ETH at $3,800) a 5% reward covers a batched renewal only for plans above about $21 per period. Options: accept a minimum plan price, let the reward climb to the whole fee, or steer cheap plans to longer periods. The numbers are in [target-design.md](target-design.md#mainnet-economics).
2. **Fee level and destination.** Assumed: 8% as today, changeable by governance up to a cap, paid to a treasury. Today the 8% is a constant and nothing can withdraw it.
3. **Upgradeable or not.** Assumed: upgradeable behind a multisig and a timelock while the contract is young. A proxy adds about 5,000 gas per transaction, which a batch pays once.
4. **Timing settings.** The grace period, the retry window and the reward range (1% to 5% in the tests) have never been set for production. The grace period also decides how many renewals fit in one batch.
5. **Which tokens.** Assumed: an allowlist. Tokens that take a fee on transfer or change balances by themselves break one-to-one accounting.
6. **Cancelling mid-period.** Assumed: no refund, access until the period ends.
7. **Switching between plans with different periods**, for example monthly to annual. Not designed yet.
8. **Licence.** The source files carry MIT, BUSL-1.1 and AGPLv3 headers, and the root `package.json` says UNLICENSED.

## What remains

In order. Each step depends on the one before it unless noted.

1. **Specify the contract.** Settle the open questions above that change behaviour (1 to 7), then write the interface: deposit, withdraw, publish a plan, subscribe, renew, renew many, switch tier, cancel, collect fees, and the read functions a seller needs.
2. **Build it** in `packages/core`, replacing FluentHost, FluentProvider and FluentToken. Emit an event for everything a sentinel or a seller has to follow; today there are none.
3. **Test it.** One test per rule. An invariant test: the tokens the contract holds always equal the sum of balances and uncollected fees. A gas test that fails when a renewal rises above a set ceiling, so the numbers in these documents stay true.
4. **Governance.** Decide and build who may upgrade, change settings and collect fees. `packages/governance` has no contracts and `IFluentDao` is an empty interface.
5. **Sentinel service.** `services/sentinel` is an empty folder. It has to follow the events, group due subscriptions by plan, leave out the ones whose reward does not cover gas, and send the batches.
6. **Seller side.** `services/website` is an empty folder. Sellers need an access check their backend can call, a checkout that deposits and subscribes in one transaction, and the integrations they get from Whop today.
7. **Ship.** Deployment scripts, a testnet run together with the sentinel, an external audit, then mainnet. None of these exist, and there is no CI.

Housekeeping that can be done at any time:

- `pnpm compile` at the root fails: `turbo.json` defines no `compile` task.
- The Cargo workspace does not load. It lists `crates/*`, which does not exist, and its comments describe another project.
- `@chainlink/contracts` and `@nomicfoundation/hardhat-foundry` are installed and unused.
- The `0.8.4` compiler entry in `hardhat.config.ts` is unused; every file compiles with 0.8.27.
