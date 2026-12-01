# Target design

The goal is a renewal that costs as close to a normal token transfer as possible, on Ethereum mainnet. This document describes the design that follows from the [decisions](README.md#decisions) and shows what it costs.

## Result

| | Gas per renewal | Against a normal transfer |
| --- | --- | --- |
| Normal ERC-20 transfer | 34,228 | 1× |
| Today | 103,500 | 3.0× |
| One contract, a renewal sent alone | 47,428 | 1.4× |
| One contract, batch of 2 | 30,996 | 0.9× |
| One contract, batch of 10 | 16,936 | 0.5× |
| One contract, batch of 50 | 14,127 | 0.4× |
| One contract, batch of 200 | 13,603 | 0.4× |

The first two rows were measured in the repo as it is. The rest were measured on a throwaway prototype of the design below, with the same compiler settings. The prototype is not in the repo and is not production code; [its limits](#what-the-prototype-left-out) are listed at the end.

A renewal sent alone cannot match a transfer. A transfer writes two storage slots. A renewal has to write four: the subscriber's balance, the provider's balance, the subscription and the sentinel's earnings. The two extra writes cost 10,000 gas.

A batch beats a transfer because three costs are paid once for the whole batch: the 21,000 every transaction pays, the provider's balance and the sentinel's earnings.

## Why one contract

Three things make today's renewal expensive, and all three come from splitting the work over three contracts.

1. **Crossing between contracts.** Each hop costs 2,600 gas the first time an address is touched, and each proxy adds a storage read and a second hop. Today that is 13,103 gas plus three of the storage reads.
2. **Looking the price up.** The host asks the registry for amount, token, recipient and interval, which takes six storage reads.
3. **Token bookkeeping.** The wrapper is a full ERC-20, so a renewal emits three `Transfer` events and updates the total supply.

With balances, plans and subscriptions in one contract, none of these remain.

## Shape

One contract, called `Fluent` here.

| Stored | Per | Contents | Read or written by a renewal |
| --- | --- | --- | --- |
| Balance | Token and account | Amount | The subscriber's on every renewal. The provider's once per batch. |
| Subscription | Provider and account | Paid-until time, plan id, flags. One slot. | On every renewal. |
| Sentinel earnings | Token and sentinel | The sentinel's reward and the protocol fee it collected. One slot. | Once per batch. |
| Settings | Contract | Fee, reward range, grace period, retry window. One slot. | Once per batch. |
| Plan | Plan id | Whether the provider published or retired it | Never. Only when subscribing. |
| Provider owner | Provider | Who may publish plans and withdraw | Never. |

**Plans are not stored.** A plan's id is the hash of its terms: provider, token, price, period and a label that tells the provider's tiers apart. A subscription records the id. Whoever renews passes the terms, and the contract checks that they hash to the recorded id. Two decisions fall out of this for free: the price cannot change under a subscriber, because there is no stored price to edit, and a renewal needs no storage read to learn the price.

If the plan id is shortened to share a slot with the paid-until time, it must keep at least 160 bits. A provider chooses both of its plans' terms, so it can search for two plans whose short ids collide.

**Balances replace the wrapper.** Depositing moves the underlying token in and credits the balance one-to-one. Withdrawing does the reverse. There is no wrapped ERC-20 and no factory.

**The provider is a ledger account, not a payout address.** Payments are credited to the provider's balance in the contract. The owner recorded for that provider may withdraw it and can be changed, which costs nothing at renewal time.

Operations:

| Who | Operation |
| --- | --- |
| Anyone | Deposit, withdraw. |
| Provider | Publish a plan, retire a plan, withdraw earnings. |
| Subscriber | Subscribe, switch tier, cancel. |
| Sentinel | Renew one subscription, renew many of one plan. |
| Governance | Change settings, collect the protocol fee. |

## Renewal rules

1. **Window.** A renewal may be sent from one grace period before the paid period ends until one retry window after it. Outside that it does nothing.
2. **Reward.** It climbs in a straight line from the minimum when the window opens to the maximum when the period ends, and stays at the maximum through the retry window. Today's code has no such cap.
3. **Split.** The subscriber pays the price. The provider receives the price minus the fee. The sentinel receives its reward out of the fee, and the protocol keeps the rest. On a price of 10.00 with today's settings, the provider gets 9.20, the sentinel between 0.10 and 0.50, and the protocol between 0.70 and 0.30.
4. **Billing date.** A successful renewal moves the paid-until time forward by exactly one period, however early or late it was sent.
5. **One period at most.** The retry window is shorter than the plan's period, so a late renewal can never be followed at once by a second charge.
6. **Shortfall.** In a batch, a subscription that is not due or cannot pay is skipped; the batch never reverts because of one account. After the retry window the subscription is closed and a new one has to be opened.

The first payment, made when subscribing, follows the same split without a sentinel: the protocol keeps the whole fee.

The grace period decides how well renewals batch. Only subscriptions inside their window can share a transaction, so a one-hour grace period, as in the tests, lets a sentinel combine only those that expire within the same hour. A grace period of a day or more gives larger batches. It does not shorten what the subscriber paid for, because of rule 4, but it does take the money from their balance that much earlier.

## Tiers

A tier is a plan. A provider that sells Basic and Pro, monthly and yearly, publishes four plans.

An account has one subscription per provider, so switching tier replaces the plan on that subscription:

- **Upgrade.** Applies at once. The subscriber pays the price difference for the time left in the period, with the usual fee. The billing date does not move.
- **Downgrade.** Recorded and applied by the next renewal, which charges the lower price. Until then the subscriber keeps the tier they paid for.
- **No refunds** in either case.

A pending downgrade is marked by a flag in the subscription slot, so renewals without one pay nothing for the feature.

This covers plans with the same period. Switching between periods, for example monthly to annual, is [not designed yet](README.md#open-questions).

## What one renewal costs

A storage slot costs 5,000 gas to update: 2,100 to read it the first time and 2,900 to write it.

| Cost | Sent alone | In a batch |
| --- | --- | --- |
| Subscriber's balance | 5,000 | 5,000 each |
| Subscription | 5,000 | 5,000 each |
| Provider's balance | 5,000 | 5,000 once |
| Sentinel earnings | 5,000 | 5,000 once |
| Event | 1,381 | 1,381 each |
| Transaction base | 21,000 | 21,000 once |
| Calldata | about 1,500 | 368 each, about 1,400 once |
| Hashing, arithmetic, decoding | about 3,500 | about 1,700 each, about 2,700 once |
| **Measured total** | **47,428** | **13,429 each, plus about 35,100 once** |

A batch is per plan. One transaction can carry batches for several plans; each further plan then adds its own provider-balance write and plan terms, roughly 6,000 gas. That figure is an estimate.

Keeping each subscription's money in its own slot, instead of one balance per token, would remove the balance write: 42,200 alone and about 9,000 in a batch, both measured. It was not chosen, because the money could then not be shared between a user's subscriptions.

## Mainnet economics

A sentinel renews a subscription only when the reward is worth more than the gas. This sets a smallest plan price that will ever be renewed.

At the prices assumed in `hardhat.config.ts`, 20 gwei and ETH at $3,800:

| | Gas | Cost of one renewal | Smallest price a 5% reward covers |
| --- | --- | --- | --- |
| Today | 103,500 | $7.87 | $157 |
| One contract, sent alone | 47,428 | $3.60 | $72 |
| One contract, batch of 10 | 16,936 | $1.29 | $26 |
| One contract, batch of 50 | 14,127 | $1.07 | $21 |

Costs scale with the gas price: at 2 gwei, divide every figure by ten. These are the repo's own assumptions, not live prices.

Ways to serve cheaper plans, none of them decided:

- **Longer periods.** A yearly plan needs one renewal where a monthly plan needs twelve.
- **Let the reward reach the whole fee.** At 8% the smallest price drops from $21 to $13. The protocol then earns nothing on the renewals that need it.
- **A longer retry window.** The reward stays at its maximum there, so a sentinel can wait for cheap gas.
- **A minimum plan price**, so that providers cannot publish plans nobody will renew.

## Later options

Not planned. Listed so that the reasoning is not lost.

- **Renewals without transactions.** Balances could be computed from elapsed periods instead of being written at each renewal, so that a subscriber who can pay costs no gas at all. Sentinels would then only close subscriptions that have run dry. It changes what the contract guarantees: a provider's earnings would rest on sentinels closing empty subscriptions in time.
- **Validity proofs.** Balances would move into a Merkle root and one proof would settle thousands of renewals for a few hundred gas each. This is a different system: circuits, a prover, published data and a way for users to exit without the operator. That estimate is from general knowledge, not from a measurement here.
- **A second chain.** The same contract on an L2 makes every figure above cost cents or less.

## What the prototype left out

The prototype measured the renewal path and nothing else. The real contract will differ in these ways:

| Left out | Expected effect on a renewal |
| --- | --- |
| Reading the settings slot. The prototype used constants. | 2,100 gas once per batch. |
| A proxy, if the contract is upgradeable | About 5,000 gas once per transaction. Measured on FluentToken: 39,428 against 34,228. |
| Storing the plan id next to the paid-until time, and checking it | No extra slot. A few hundred gas. |
| The retry window and the pending-downgrade flag | Comparisons only. No extra slot unless a downgrade is pending. |
| Deposit, withdraw, subscribe, switch, cancel | None on renewals. Their own cost is not measured yet. |

With a proxy and the settings read, a renewal sent alone would cost about 54,500, and a batch of two would land at about the cost of a transfer instead of below it. From three renewals in a batch, each stays below a transfer either way.

The prototype keyed a subscription by plan and account. The design keys it by provider and account and stores the plan id, which touches the same number of slots.

The prototype was not hand-tuned. Its figures should be re-measured on the real contract and then held by a gas test.
