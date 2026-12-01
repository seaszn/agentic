# Target design

The goal is a renewal that costs as close to a normal token transfer as possible, on Ethereum mainnet. This document describes the design that follows from the [decisions](README.md#decisions) and shows what it costs. The design is built as [Fluent.sol](../packages/core/contracts/Fluent.sol), [FluentTokenFactory.sol](../packages/core/contracts/FluentTokenFactory.sol) and [FluentToken.sol](../packages/core/contracts/FluentToken.sol).

## Result

| | Gas per renewal | Against a normal transfer |
| --- | --- | --- |
| Normal ERC-20 transfer | 34,228 | 1× |
| The old contracts | 103,500 | 3.0× |
| A renewal sent alone | 62,636 | 1.8× |
| Batch of 2 | 40,096 | 1.2× |
| Batch of 3 | 32,082 | 0.9× |
| Batch of 10 | 20,871 | 0.6× |
| Batch of 50 | 17,029 | 0.5× |
| Batch of 200 | 16,308 | 0.5× |

The first two rows were measured on the contracts this design replaces. The rest were measured on FluentToken.sol through its proxy, with the repo's compiler settings. Its tests fail when a renewal sent alone rises above 63,500 gas, or a renewal in a batch of 50 above 17,400. [How the figures were measured](#how-the-figures-were-measured) is described at the end.

A renewal sent alone cannot match a transfer. A transfer writes two storage slots and emits one event. A renewal has to write five slots: the subscriber's balance, the subscription, the balance the token holds for others, the provider's earnings and the sentinel's earnings. It also emits a second event. The three extra writes cost 15,000 gas, the second event 1,756, and the proxy and the settings read about 7,000.

A batch beats a transfer because most of these costs are paid once for the whole batch: the 21,000 every transaction pays, the proxy, the settings read, and the first write to the token's own balance, the provider's earnings and the sentinel's earnings.

Two cheaper designs were measured and not chosen: [a tighter storage layout](#cheaper-layouts), and [balances kept inside one contract](#balances-in-the-wallet) instead of in a wrapped token.

## Why a renewal stays inside one contract

Three things made the old renewal expensive, and all three came from splitting the work over three contracts.

1. **Crossing between contracts.** Each hop costs 2,600 gas the first time an address is touched, and each proxy adds a storage read and a second hop. In the old contracts that was 13,103 gas plus three of the storage reads.
2. **Looking the price up.** The host asked the registry for amount, token, recipient and interval, which took six storage reads.
3. **Token bookkeeping.** A renewal emitted three `Transfer` events and updated the total supply.

In this design everything a renewal touches sits in the wrapped token: the balances, the subscriptions and a copy of the settings. A renewal never calls the host or the factory, emits one `Transfer` and leaves the total supply alone.

## Shape

Three kinds of contract.

- **The host**, [Fluent.sol](../packages/core/contracts/Fluent.sol), exists once. It holds who governs, the settings and the providers.
- **The factory**, [FluentTokenFactory.sol](../packages/core/contracts/FluentTokenFactory.sol), exists once. It creates the tokens, passes the host's settings on to them, sets their minimum plan prices and upgrades them.
- **A wrapped token**, [FluentToken.sol](../packages/core/contracts/FluentToken.sol), exists once per underlying token: one for USDT, one for USDC, one for ETH. It wraps its underlying token one-to-one, the way WETH wraps ETH, and it runs the subscriptions paid in it.

The factory and the tokens build on [FluentHostable.sol](../packages/core/contracts/FluentHostable.sol), which records the host they belong to.

What a wrapped token stores:

| Stored | Per | Contents | Read or written by a renewal |
| --- | --- | --- | --- |
| Balance | Account | The ERC-20 balance, a full 256-bit number | The subscriber's and the token's own, on every renewal. |
| Subscription | Provider and account | Plan id, paid-until time, a cancelled flag and a downgrade flag. One slot. | On every renewal. |
| Provider earnings | Provider | Amount | Once per batch. |
| Sentinel earnings | Sentinel | The sentinel's reward and the protocol fee it collected. One slot. | Once per batch. |
| Settings | Token | A copy of the host's: pause switch, fee, largest reward, grace period, retry window. One slot. | Once per batch. |
| Plan | Plan id | Whether it is open to new subscribers | Never. Only when subscribing or switching. |
| Minimum price | Token | The smallest price a plan may have, zero while the token is closed | Never. Only when depositing or publishing. |
| Protocol fees | Token | The fees on first payments and upgrades | Never. |
| Recorded downgrade | Provider and account | The plan the next renewal moves to | Only for a subscription that is downgrading. |

The host stores the settings, the addresses of governance, the guardian, the treasury and the factory, and the providers with their names and owners. The factory stores the list of tokens and the address of the code every token runs.

**A token works as WETH.** `deposit` takes the underlying token and mints the same amount of the wrapped token to the caller. `withdraw` burns it and returns the underlying token. The ETH token takes ETH directly, also when ETH is simply sent to it. The wrapped token is a normal ERC-20: it shows in a wallet and can be transferred. A deposit mints what arrived, which is the amount sent unless the underlying token takes a fee on transfers. A token is named after what it wraps: Tether USD becomes "Fluent Tether USD" with the symbol "USDT.fl".

**Payments wait in the token's own balance.** A payment moves wrapped tokens from the subscriber to the token contract itself, which shows as an ordinary `Transfer`. The provider's earnings, the sentinel's reward and the protocol's fees are entries that say whose those tokens are. Each is paid out in wrapped tokens: a provider's owner withdraws earnings, a sentinel claims its rewards, and anyone can send the protocol's fees to the treasury. Nobody else can transfer to the token's own address, so its balance always equals what it owes.

**Plans are not stored.** A plan's id is the hash of the token's address and the plan's terms: provider, price, period and a label that tells the provider's tiers apart. A subscription records the id. Whoever renews passes the terms, and the contract checks that they hash to the recorded id. Two decisions fall out of this for free: the price cannot change under a subscriber, because there is no stored price to edit, and a renewal needs no storage read to learn the price.

The id keeps 160 bits of the hash, so that it shares a slot with the paid-until time. It cannot be shorter: a provider chooses both of its plans' terms, so it can search for two plans whose ids collide.

**The provider is a ledger account, not a payout address.** A provider is registered once at the host and can sell in every token. Payments are credited to the provider's earnings in the token they were made in. The owner recorded at the host may withdraw them and can be changed, which costs nothing at renewal time.

Operations:

| Who | Where | Operation |
| --- | --- | --- |
| Anyone | Token | Deposit, withdraw, transfer. Send the protocol's fees to the treasury. |
| Provider | Host | Open a provider, hand it to another owner. |
| Provider | Token | Publish a plan, retire a plan, withdraw earnings. |
| Subscriber | Token | Subscribe, switch plan, cancel. |
| Sentinel | Token | Renew one subscription, renew many of one plan, claim rewards. |
| Guardian | Host | Pause deposits, subscribing, switching and renewals in every token. Nothing else. |
| Governance, through the timelock | Host | Change settings, name the guardian and the treasury, lift a pause, upgrade the host. |
| Governance, through the timelock | Factory | Create a token, set its minimum plan price, upgrade the tokens and the factory. |

## Control

The host, the factory and every token are upgradeable: each stands behind its own proxy. Whoever can upgrade can take every deposit, so that power is fenced in.

- **Upgrades** go only through a timelock, a contract that makes each change wait before it applies (48 hours to start), controlled by a multisig. Everyone sees an upgrade before it applies, and anyone who objects can withdraw first. A token accepts an upgrade from the factory only, and the factory moves all tokens to the new code in one step.
- **Settings** are kept at the host and copied through the factory into every token when they change, so that a renewal reads them without leaving the token. They change through the same timelock and only within limits written in the code: a fee of at most 10%, a reward no larger than the fee, and a grace period and retry window that each stay under half the plan's period.
- **A guardian key** can pause deposits, subscribing, switching and renewals in every token at once. It cannot lift the pause, upgrade, change settings or move money.
- **A pause is lifted by governance**, so it lasts at least as long as the timelock. A subscription that falls due meanwhile and passes its retry window lapses, and its subscriber has to subscribe again. Whether that is acceptable is an [open question](README.md#open-questions).
- **Withdrawing, transferring and cancelling cannot be paused.** The price of that guarantee is that a fault in withdraw itself has to wait out the timelock, so that function stays small and gets the most review.
- **Each new version** is checked for storage compatibility with the OpenZeppelin upgrades plugin before it is proposed.

The host knows only the timelock's address, and the factory asks the host who governs. A DAO can later replace the multisig behind it without a change to the contracts.

## Renewal rules

1. **Window.** A renewal may be sent from one grace period before the paid period ends until one retry window after it. Outside that it does nothing.
2. **Reward.** It climbs in a straight line from zero when the window opens to its maximum when the period ends, and stays there through the retry window. The maximum is 5% of the price. The old code started at 1% and had no cap.
3. **Split.** The subscriber pays the price. The provider receives the price minus the fee of 8%. The sentinel receives its reward out of the fee, and the protocol keeps the rest, which is at least 3% of the price. On a price of 10.00, the provider gets 9.20, the sentinel between 0.00 and 0.50, and the protocol between 0.80 and 0.30.
4. **Billing date.** A successful renewal moves the paid-until time forward by exactly one period, however early or late it was sent.
5. **One period at most.** The grace period and the retry window are shares of the plan's period, each under half of it. A late renewal can therefore never be followed at once by a second charge, also when the settings change in between.
6. **Shortfall.** In a batch, a subscription that is not due or cannot pay is skipped; the batch never reverts because of one account. After the retry window the subscription is closed and a new one has to be opened.

A subscription starts at the second it is opened, and its first period ends exactly one period later. The first payment, made when subscribing, and the payment for a tier upgrade follow the same split without a sentinel: the protocol keeps the whole fee.

The reward starts at zero because a sentinel's cost is gas, which does not depend on the plan's price. A sentinel sends a renewal as soon as the reward covers its gas, so the reward settles near the gas cost and the rest of the fee stays with the protocol. With a minimum of 1%, a plan of $1,000 would pay the sentinel $10 for less than $1 of gas. The team runs its own sentinel, which renews as soon as the reward covers its gas, so no other sentinel gains by waiting for more.

The grace period decides how well renewals batch. Only subscriptions inside their window can share a transaction. With a grace period of 10% of the period, as in the tests, a sentinel can combine daily subscriptions that end within the same 2.4 hours, and monthly ones that end within the same three days. A longer grace period gives larger batches. It does not shorten what the subscriber paid for, because of rule 4, but it does take the money from their balance that much earlier.

## Tiers

A tier is a plan. A provider that sells Basic and Pro, monthly and yearly, publishes four plans. Each token the provider accepts is a further plan with its own price, published in that token, so the same tiers in USDC and USDT are eight plans. A subscriber picks one plan and pays from their balance of that plan's token.

An account has one subscription per provider in each token, so switching tier replaces the plan on that subscription:

- **Upgrade.** Applies at once. The subscriber pays the price difference for the time left in the period, with the usual fee. The billing date does not move.
- **Downgrade.** Recorded and applied by the next renewal, which charges the lower price. Until then the subscriber keeps the tier they paid for.
- **No refunds** in either case.

A pending downgrade is marked by a flag in the subscription slot, so renewals without one pay nothing for the feature. Switching to the plan a subscription is already on drops a recorded downgrade.

This covers plans with the same period, in the same token. Switching period or token, for example monthly to annual or USDC to USDT, is [not designed yet](README.md#open-questions).

## What one renewal costs

A storage slot costs 5,000 gas to update: 2,100 to read it the first time and 2,900 to write it.

| Cost | Sent alone | In a batch |
| --- | --- | --- |
| Subscriber's balance | 5,000 | 5,000 each |
| Subscription | 5,000 | 5,000 each |
| The token's own balance | 5,000 | 200 each, 4,800 once |
| Provider's earnings | 5,000 | 5,000 once |
| Sentinel earnings | 5,000 | 5,000 once |
| Two events: the transfer, and the renewal with its plan and account | 3,512 | 3,512 each |
| Transaction base | 21,000 | 21,000 once |
| Proxy | about 4,800 | about 4,800 once |
| Settings, with the pause switch | 2,100 | 2,100 once |
| Calldata | about 1,500 | 368 each, about 1,600 once |
| Hashing, arithmetic, decoding | about 4,700 | about 2,000 each, about 3,700 once |
| **Measured total** | **62,636** | **16,068 each, plus about 48,000 once** |

A batch is per plan. Renewing several plans in one transaction is not built.

### A renewal sent alone

A renewal sent alone costs 62,636 gas, because it carries by itself the 48,000 gas a batch pays once. It cannot reach a transfer: the 21,000 every transaction pays, the proxy, and the five slots it writes already come to more than 34,228. What was tried or worked out:

| Change | Effect on a renewal sent alone | Status |
| --- | --- | --- |
| Single renewals of different sellers share one transaction, through a general `multicall` | 40,438 each at three, 33,873 at six, 31,250 at ten | Measured on a throwaway variant. Not built. Six is the first number below a transfer. |
| An access list on the sentinel's transaction | 1,600 more, not less | Measured. Listing the slots costs more than reading them warm saves, until a transaction touches about 25 of them. |
| The settings and the pause switch in the code instead of in a storage slot | About 2,200 less | Estimate. A settings change becomes an upgrade, and a pause switches every token to a paused copy of the code. |
| One event instead of two | About 1,850 less | Estimate. The renewal event goes, and a renewal is recognised by its transfer. |
| Token balances written by hand, without a balance of the token's own | About 5,400 less | Estimate. Replaces OpenZeppelin's ERC-20 bookkeeping, and the total supply is computed from what the token holds. |
| No reward slot when the protocol's own sentinel renews | About 5,000 less, for those renewals only | Estimate. |

With every estimate applied, a renewal sent alone would cost between 47,000 and 52,000 gas, about 1.4 to 1.5 times a transfer. Sharing the transaction is the only way below a transfer.

### Cheaper layouts

Measured and not chosen ([decision 20](README.md#decisions)). The design keeps a slot per subscription and a full 256-bit balance, so that ETH and other tokens with 18 decimals work without a limit. This section records what the alternatives would save.

The comparison was made on a throwaway prototype, before the contracts existed. There a batched renewal cost 13,398 gas, of which 5,000 is the subscription's own slot. Two ways to do without that slot were measured on the same prototype, in gas per renewal:

| Renewals in one transaction | A slot per subscription | A bit in a shared word | Next to the balance | Next to the balance, one event per batch |
| --- | --- | --- | --- | --- |
| 1 | 55,299 | 58,775 | 50,881 | 51,852 |
| 2 | 34,346 | 33,530 | 29,541 | 29,520 |
| 10 | 17,582 | 13,331 | 12,466 | 11,652 |
| 50 | 14,232 | 9,293 | 9,053 | 8,081 |
| 200 | 13,606 | 8,571 | 8,413 | 7,413 |

Every figure in this table went through the prototype's batch function. Sent alone through its own function, the first layout cost 54,201 on the prototype and the third 49,715. The contracts as built cost more than the first column, because a wrapped token adds a transfer event and one more balance to write. Their figures are in [Result](#result).

- **A bit in a shared word.** Subscribers with the same plan and billing date form a group. One storage word holds a "paid" bit and an "eligible" bit for each of 112 of them, so the group's record costs one write. A bit cannot hold a date, so billing dates have to be rounded to a grid, and switching tier means changing group. The contract also has to look up which bit belongs to an account, a storage read of 2,100 gas per renewal. The rounding rules this layout out, because dates stay exact to the second ([decision 17](README.md#decisions)), and the next layout is cheaper at every batch size.
- **Next to the balance.** One slot per account holds the balance and three subscriptions, each a plan number, a paid-until time and flags. A renewal then updates one slot per subscriber instead of two, with no shared dates and no lookup. Every date stays exact to the second, and the prototype stored it that way. It costs five things. An account can hold three subscriptions per token; a fourth needs overflow slots, which renew at the cost of the layout above. Plans are stored once under a short number instead of being passed and hashed at every renewal; they still cannot be edited. The code packs more fields into one word, which the invariant test has to cover. The rule of one subscription per provider is no longer built into the storage key and has to be checked when subscribing. And the token's balances have to be written by hand instead of with OpenZeppelin's ERC-20.
- **One event per batch.** The batch emits one event that lists the renewed accounts, instead of one event per renewal. This one does not depend on the layout and is [still open](README.md#open-questions). In a wrapped token every payment already shows as a `Transfer` that can be searched by account, so less is lost than in the prototype.

With times in seconds, a subscription takes 58 of the slot's 256 bits: 24 for the plan number, 32 for the paid-until time and 2 for flags. That allows about 16.7 million plans and dates until the year 2106. The balance gets the bits that are left. Their number limits the largest balance an account can hold, not its precision: amounts stay exact to the token's smallest unit, a read returns an ordinary 256-bit number, and a deposit that would pass the limit is refused.

| Subscriptions in the slot | Bits for the balance | Largest balance, token with 18 decimals |
| --- | --- | --- |
| 3 | 82 | About 4.8 million tokens |
| 2 | 140 | More than any real token's supply |
| None, a slot per subscription | 256 | No limit |

For a token with 6 decimals, such as USDC, 82 bits is already far more than the whole supply. A plan's own slot holds the provider, a price of 80 bits and one of the five period lengths. The prototype used a simpler division, 64 bits for the balance and 64 for each of three subscriptions, also in seconds. The divisions in the table are arithmetic and were not measured; they change constants in the code, not the number of slots.

Each renewal has to change the subscriber's balance, which is one slot, so the third layout is close to the floor for a stored, shared balance. Going well below it means no write per subscriber at all. There are two ways. Each subscription's money can be locked in advance for whole periods, which gives up the shared balance of decision 7. Or balances can be computed from elapsed time instead of stored, which is the first of the [later options](#later-options).

An earlier prototype kept each subscription's money in its own slot: 42,200 alone and about 9,000 in a batch, without a proxy or a pause switch. It was not chosen, because the money could then not be shared between a user's subscriptions. The third layout reaches about the same cost and keeps the shared balance.

### Balances in the wallet

Decision 8 puts balances in a wrapped token, so that they show in the wallet. Two other places for the money were measured, in gas per renewal:

| Renewals in one transaction | A wrapped token, as built | Inside one contract | Real USDT, pulled | Real USDC, pulled |
| --- | --- | --- | --- | --- |
| 1 | 62,636 | 56,683 | 81,238 | 84,010 |
| 3 | 32,082 | 28,383 | 42,623 | 45,062 |
| 10 | 20,871 | 18,035 | 28,669 | 30,991 |
| 50 | 17,029 | 14,489 | 23,886 | 26,168 |

- **Inside one contract.** Built first, then replaced by the wrapped token. One contract held a plain balance per token and account, which no wallet shows. It is cheaper by one event per renewal and one slot per transaction: a wrapped token emits a `Transfer` for every payment and keeps what it owes as a balance of its own.
- **Pulled from the wallet.** Nothing is deposited. The subscriber gives the contract an allowance, and each renewal takes the price from the wallet with `transferFrom`. That call makes a renewal cost about 23,000 gas for USDT and about 25,000 for USDC in a large batch, measured on throwaway variants against the real tokens on a fork of mainnet at block 26,536,709. A capped allowance costs USDT another 3,200 per renewal; USDC rewrites the allowance in every case.

Pulling changes more than the gas. The money is not set aside, so a renewal fails when the wallet is empty. ETH cannot be pulled and would have to be wrapped. And every subscriber gives an allowance to an upgradeable contract, which an upgrade could use up to its full amount.

Before the wrapped token was built, it was estimated at 58,426 gas alone and 16,313 in a batch of 50, by adding one event to the first contract. The built token costs more than that estimate. It also writes the balance it holds for others, once per transaction, and it uses OpenZeppelin's ERC-20 bookkeeping unchanged, which reads the subscriber's balance twice.

## Mainnet economics

A sentinel renews a subscription only when the reward is worth more than the gas. This sets a smallest plan price that will ever be renewed.

At the prices assumed in `hardhat.config.ts`, 20 gwei and ETH at $1,680:

| | Gas | Cost of one renewal | Smallest price a 5% reward covers |
| --- | --- | --- | --- |
| The old contracts | 103,500 | $3.48 | $70 |
| Sent alone | 62,636 | $2.10 | $42 |
| Batch of 10 | 20,871 | $0.70 | $14 |
| Batch of 50 | 17,029 | $0.57 | $11 |
| Not chosen: balances inside one contract, batch of 50 | 14,489 | $0.49 | $10 |
| Not chosen: subscriptions next to the balance, batch of 50, on the prototype | 9,053 | $0.30 | $6 |

Costs scale with the gas price: at 2 gwei, divide every figure by ten. These are the repo's own assumptions, not live prices. On 2026-12-01 the project owner read 0.23 gwei, at which a renewal sent alone costs about $0.02 and a plan of $0.50 pays for it.

The protocol's income on a renewal is the fee minus the sentinel's reward, and the reward settles near the gas cost. Gas saved is therefore income for the protocol: every 1,000 gas less per renewal is about $0.03 more at these prices.

| Plan price per period | Protocol keeps at least (3%) | Protocol keeps when the reward settles at gas |
| --- | --- | --- |
| $40 | $1.20 | $2.63 |
| $100 | $3.00 | $7.43 |
| $1,000 | $30.00 | $79.43 |

The last column takes $0.57 of gas, a batch of 50.

For plans too small to pay for their own renewal, this was decided:

- **A minimum plan price per token**, checked when a plan is published, so that providers cannot publish plans nobody will renew. The rule of thumb is a largest reward of about twice the gas, because early batches are small. That is about $23 per period at 20 gwei and about $2 at 2 gwei. The value itself is not set.
- **Longer periods** for cheaper products. A yearly plan needs one renewal where a monthly plan needs twelve.
- **The reward does not reach the whole fee.** That would lower the smallest price from $11 to $7 and leave the protocol nothing on the renewals that need it.

The retry window helps as well. The reward stays at its maximum there, so a sentinel can wait for cheap gas.

## Later options

Not planned. Listed so that the reasoning is not lost.

- **Renewals without transactions.** Balances could be computed from elapsed periods instead of being written at each renewal, so that a subscriber who can pay costs no gas at all. Sentinels would then only close subscriptions that have run dry. It changes what the contract guarantees: a provider's earnings would rest on sentinels closing empty subscriptions in time.
- **Validity proofs.** Balances would move into a Merkle root and one proof would settle thousands of renewals for a few hundred gas each. This is a different system: circuits, a prover, published data and a way for users to exit without the operator. That estimate is from general knowledge, not from a measurement here.
- **A second chain.** The same contracts on an L2 make every figure above cost cents or less.

## How the figures were measured

Each figure is the gas of one transaction on the Hardhat network, with the compiler settings of the repo: Solidity 0.8.27, the optimizer at 200 runs and the IR pipeline. The token is called through the proxy the factory deploys for it.

- **A renewal that is not the first.** Every subscription was renewed once before the measured renewal, so that the slots it writes are already in use. A sentinel's first renewal in a token costs 17,100 more, once, because its earnings slot is new.
- **A balance that does not reach zero.** Clearing a storage slot is refunded, which makes a renewal that empties a balance look about 4,800 gas cheaper than it is.
- **Daily plans in a token with 18 decimals.** Other terms change the calldata by a few hundred gas.

The gas reporter prints the cost of the other functions when the tests run. Subscribing costs between 63,000 and 132,000 gas, depending on how many of the slots it writes are new. Wrapping costs between 56,000 and 119,000, and unwrapping between 40,000 and 75,000.

Before the contracts existed, the design was measured on throwaway prototypes that are not in the repo. The last one measured 54,201 for a renewal sent alone and 14,232 in a batch of 50. The [cheaper layouts](#cheaper-layouts) were measured on that prototype.
