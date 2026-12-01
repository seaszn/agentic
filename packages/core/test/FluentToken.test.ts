import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, setBalance, time } from "@nomicfoundation/hardhat-network-helpers";
import type { MockFeeERC20 } from "+types";
import { FEE, GRACE, MAX_REWARD, MIN_PRICE, RETRY, fluentFixture, tokenAt } from "./shared/fixtures";
import { ETH_1, Interval, Outcome, planId, providerId, type Plan } from "./shared/utils";

const DAY = 24n * 60n * 60n;
const SCALE = 100_000n;

// The fixture's plan is daily
const GRACE_PERIOD = (DAY * GRACE) / SCALE;
const RETRY_WINDOW = (DAY * RETRY) / SCALE;

const fee = (amount: bigint) => (amount * FEE) / SCALE;
const maxReward = (amount: bigint) => (amount * MAX_REWARD) / SCALE;

describe("FluentToken", function () {
    async function subscribedFixture() {
        const fixture = await fluentFixture();
        const { token, account, plan } = fixture;

        await token.connect(account).subscribe(plan);

        return { ...fixture, paidUntil: BigInt(await time.latest()) + DAY };
    }

    // A second, dearer tier of the same provider
    async function tiersFixture() {
        const fixture = await fluentFixture();
        const { token, owner, plan } = fixture;
        const pro: Plan = { ...plan, price: ETH_1 * 3n, tier: ethers.encodeBytes32String("pro") };

        await token.connect(owner).publish(pro);

        return { ...fixture, pro };
    }

    describe("Initialization", function () {
        it("Should not initialize twice, nor the implementation", async function () {
            const { token, implementation, other } = await loadFixture(fluentFixture);
            const settings = { paused: false, fee: FEE, maxReward: MAX_REWARD, grace: GRACE, retry: RETRY };

            for (const target of [token, await tokenAt(implementation)]) {
                await expect(target.connect(other).initialize(other, other, "Fluent", "FL", 18, MIN_PRICE, settings))
                    .to.be.revertedWithCustomError(token, "InvalidInitialization");
            }
        });

        it("Should take its settings, its minimum price and its code from the factory only", async function () {
            const { token, implementation, governance } = await loadFixture(fluentFixture);
            const settings = { paused: true, fee: 0n, maxReward: 0n, grace: 0n, retry: 0n };

            const calls = [
                () => token.connect(governance).configure(settings),
                () => token.connect(governance).setMinPrice(0n),
                () => token.connect(governance).upgradeToAndCall(implementation, "0x"),
            ];

            for (const call of calls) {
                await expect(call()).to.be.revertedWithCustomError(token, "Unauthorized").withArgs(governance.address);
            }
        });
    });

    describe("deposit", function () {
        it("Should wrap one-to-one, as WETH does", async function () {
            const { token, underlying, account, other, balance } = await loadFixture(fluentFixture);

            expect(await token.balanceOf(account)).to.eq(balance);
            expect(await token.totalSupply()).to.eq(balance);
            expect(await underlying.balanceOf(token)).to.eq(balance);

            await underlying.mint(other, ETH_1);
            await underlying.connect(other).approve(token, ETH_1);

            await expect(token.connect(other)["deposit(uint256)"](ETH_1))
                .to.emit(token, "Deposit")
                .withArgs(other.address, ETH_1);
            expect(await token.balanceOf(other)).to.eq(ETH_1);
        });

        it("Should wrap ETH, also when it is sent straight to the token", async function () {
            const { ether, account } = await loadFixture(fluentFixture);

            await expect(ether.connect(account)["deposit()"]({ value: ETH_1 })).to.changeEtherBalance(ether, ETH_1);
            await account.sendTransaction({ to: ether, value: ETH_1 });

            expect(await ether.balanceOf(account)).to.eq(ETH_1 * 2n);
            expect(await ether.totalSupply()).to.eq(ETH_1 * 2n);
            expect(await ethers.provider.getBalance(ether)).to.eq(ETH_1 * 2n);
        });

        it("Should mint what arrived when the underlying token takes a fee", async function () {
            const { factory, governance, account } = await loadFixture(fluentFixture);
            const taxed = await ethers.deployContract("MockFeeERC20", ["Fee Token", "FEE"]) as unknown as MockFeeERC20;

            await factory.connect(governance).createToken(taxed, MIN_PRICE);
            const wrapped = await tokenAt(await factory.tokenOf(taxed));

            await taxed.mint(account, ETH_1);
            await taxed.connect(account).approve(wrapped, ETH_1);
            await wrapped.connect(account)["deposit(uint256)"](ETH_1);

            expect(await wrapped.balanceOf(account)).to.eq(ETH_1 - ETH_1 / 100n);
            expect(await wrapped.totalSupply()).to.eq(await taxed.balanceOf(wrapped));
        });

        it("Should take ETH in the ETH token only, and tokens in the others only", async function () {
            const { token, ether, account } = await loadFixture(fluentFixture);

            await expect(token.connect(account)["deposit()"]({ value: 1n }))
                .to.be.revertedWithCustomError(token, "ValueInvalid");
            await expect(account.sendTransaction({ to: token, value: 1n }))
                .to.be.revertedWithCustomError(token, "ValueInvalid");
            await expect(ether.connect(account)["deposit(uint256)"](1n))
                .to.be.revertedWithCustomError(ether, "ValueInvalid");
        });

        it("Should revert while governance has closed the token", async function () {
            const { factory, token, ether, underlying, governance, account } = await loadFixture(fluentFixture);

            await factory.connect(governance).setMinPrice(token, 0n);
            await factory.connect(governance).setMinPrice(ether, 0n);

            await expect(token.connect(account)["deposit(uint256)"](0n))
                .to.be.revertedWithCustomError(token, "TokenClosed");
            await expect(ether.connect(account)["deposit()"]({ value: 1n }))
                .to.be.revertedWithCustomError(ether, "TokenClosed");

            // What is inside can still leave
            await expect(token.connect(account).withdraw(ETH_1)).to.changeTokenBalance(underlying, account, ETH_1);
        });
    });

    describe("withdraw", function () {
        it("Should unwrap one-to-one", async function () {
            const { token, underlying, account, balance } = await loadFixture(fluentFixture);

            await expect(token.connect(account).withdraw(ETH_1))
                .to.emit(token, "Withdrawal")
                .withArgs(account.address, ETH_1);

            expect(await underlying.balanceOf(account)).to.eq(ETH_1);
            expect(await token.balanceOf(account)).to.eq(balance - ETH_1);
            expect(await token.totalSupply()).to.eq(balance - ETH_1);
        });

        it("Should unwrap ETH", async function () {
            const { ether, account } = await loadFixture(fluentFixture);

            await ether.connect(account)["deposit()"]({ value: ETH_1 });

            await expect(ether.connect(account).withdraw(ETH_1)).to.changeEtherBalance(account, ETH_1);
            expect(await ether.totalSupply()).to.eq(0n);
        });

        it("Should revert above the balance", async function () {
            const { token, account, balance } = await loadFixture(fluentFixture);

            await expect(token.connect(account).withdraw(balance + 1n))
                .to.be.revertedWithCustomError(token, "ERC20InsufficientBalance");
        });
    });

    describe("transfer", function () {
        it("Should move wrapped tokens like any ERC-20", async function () {
            const { token, account, sentinel, other, balance } = await loadFixture(fluentFixture);

            await expect(token.connect(account).transfer(other, ETH_1)).to.changeTokenBalance(token, other, ETH_1);

            await token.connect(account).approve(sentinel, ETH_1);
            await token.connect(sentinel).transferFrom(account, other, ETH_1);

            expect(await token.balanceOf(other)).to.eq(ETH_1 * 2n);
            expect(await token.balanceOf(account)).to.eq(balance - ETH_1 * 2n);
            expect(await token.totalSupply()).to.eq(balance);
        });

        it("Should revert to the token itself", async function () {
            const { token, account, sentinel } = await loadFixture(fluentFixture);

            await token.connect(account).approve(sentinel, ETH_1);

            await expect(token.connect(account).transfer(token, ETH_1))
                .to.be.revertedWithCustomError(token, "AccountInvalid");
            await expect(token.connect(sentinel).transferFrom(account, token, ETH_1))
                .to.be.revertedWithCustomError(token, "AccountInvalid");
        });
    });

    describe("publish", function () {
        it("Should open the plan under the hash of the token and its terms", async function () {
            const { token, owner, plan } = await loadFixture(fluentFixture);
            const weekly: Plan = { ...plan, interval: Interval.Weekly };
            const id = planId(await token.getAddress(), weekly);

            expect(await token.planId(plan)).to.eq(planId(await token.getAddress(), plan));
            expect(await token.published(planId(await token.getAddress(), plan))).to.eq(true);

            await expect(token.connect(owner).publish(weekly))
                .to.emit(token, "PlanPublished")
                .withArgs(id, weekly.provider, weekly.price, weekly.interval, weekly.tier);
        });

        it("Should take one price per token for the same tier", async function () {
            const { token, ether, owner, plan } = await loadFixture(fluentFixture);
            const inEth: Plan = { ...plan, price: ETH_1 / 10n };

            await ether.connect(owner).publish(inEth);

            expect(await ether.published(planId(await ether.getAddress(), inEth))).to.eq(true);
            expect(await token.published(planId(await token.getAddress(), inEth))).to.eq(false);

            // The same terms in two tokens are two plans
            expect(await ether.planId(plan)).to.not.eq(await token.planId(plan));
        });

        it("Should revert below the token's minimum price", async function () {
            const { token, owner, plan } = await loadFixture(fluentFixture);

            await expect(token.connect(owner).publish({ ...plan, price: MIN_PRICE - 1n }))
                .to.be.revertedWithCustomError(token, "PlanPriceInvalid");
        });

        it("Should revert while governance has closed the token", async function () {
            const { factory, token, governance, owner, plan } = await loadFixture(fluentFixture);

            await factory.connect(governance).setMinPrice(token, 0n);

            await expect(token.connect(owner).publish({ ...plan, price: ETH_1 * 2n }))
                .to.be.revertedWithCustomError(token, "TokenClosed");
        });

        it("Should revert when not called by the provider's owner", async function () {
            const { token, other, plan } = await loadFixture(fluentFixture);

            for (const provider of [plan.provider, providerId("unknown", other.address)]) {
                await expect(token.connect(other).publish({ ...plan, provider, price: ETH_1 * 2n }))
                    .to.be.revertedWithCustomError(token, "Unauthorized")
                    .withArgs(other.address);
            }
        });

        it("Should follow the provider to its new owner", async function () {
            const { fluent, token, owner, other, provider, plan } = await loadFixture(fluentFixture);
            const dearer: Plan = { ...plan, price: ETH_1 * 2n };

            await fluent.connect(owner).transferProvider(provider, other);

            await expect(token.connect(owner).publish(dearer)).to.be.revertedWithCustomError(token, "Unauthorized");
            await expect(token.connect(other).publish(dearer)).to.emit(token, "PlanPublished");
        });

        it("Should revert if the plan is already published", async function () {
            const { token, owner, plan } = await loadFixture(fluentFixture);

            await expect(token.connect(owner).publish(plan))
                .to.be.revertedWithCustomError(token, "PlanAlreadyPublished");
        });
    });

    describe("retire", function () {
        it("Should close the plan to new subscribers and keep renewing the others", async function () {
            const { token, owner, account, sentinel, other, plan, paidUntil } = await loadFixture(subscribedFixture);

            await token.connect(owner).retire(plan);

            await expect(token.connect(other).subscribe(plan))
                .to.be.revertedWithCustomError(token, "PlanNotPublished");

            await time.setNextBlockTimestamp(paidUntil);
            await expect(token.connect(sentinel).renew(plan, account)).to.emit(token, "Renewed");
        });

        it("Should revert when not called by the provider's owner", async function () {
            const { token, other, plan } = await loadFixture(fluentFixture);

            await expect(token.connect(other).retire(plan)).to.be.revertedWithCustomError(token, "Unauthorized");
        });
    });

    describe("subscribe", function () {
        it("Should start at the second it is opened", async function () {
            const { token, account, provider, plan } = await loadFixture(fluentFixture);
            const id = planId(await token.getAddress(), plan);
            const start = BigInt(await time.latest()) + 1_234n;

            await time.setNextBlockTimestamp(start);
            await expect(token.connect(account).subscribe(plan))
                .to.emit(token, "Subscribed")
                .withArgs(id, account.address, start + DAY);

            expect(await token.getSubscription(provider, account)).to.deep.eq([id, start + DAY, false, false]);
        });

        it("Should take the price out of the wallet and leave the whole fee to the protocol", async function () {
            const { token, account, sentinel, balance, provider, plan } = await loadFixture(subscribedFixture);

            expect(await token.balanceOf(account)).to.eq(balance - plan.price);
            expect(await token.balanceOf(token)).to.eq(plan.price);
            expect(await token.totalSupply()).to.eq(balance);

            expect(await token.earningsOf(provider)).to.eq(plan.price - fee(plan.price));
            expect(await token.fees()).to.eq(fee(plan.price));
            expect(await token.earnedBy(sentinel)).to.deep.eq([0n, 0n]);
        });

        it("Should show the payment as a transfer", async function () {
            const { token, account, plan } = await loadFixture(fluentFixture);

            await expect(token.connect(account).subscribe(plan))
                .to.emit(token, "Transfer")
                .withArgs(account.address, await token.getAddress(), plan.price);
        });

        it("Should revert while the subscription is paid for", async function () {
            const { token, account, plan } = await loadFixture(subscribedFixture);

            await expect(token.connect(account).subscribe(plan))
                .to.be.revertedWithCustomError(token, "SubscriptionActive");
        });

        it("Should start afresh once the paid period is over", async function () {
            const { token, account, provider, plan, paidUntil } = await loadFixture(subscribedFixture);

            await time.setNextBlockTimestamp(paidUntil + 5n);
            await token.connect(account).subscribe(plan);

            expect((await token.getSubscription(provider, account)).paidUntil).to.eq(paidUntil + 5n + DAY);
        });

        it("Should revert for a plan that is not published", async function () {
            const { token, account, plan } = await loadFixture(fluentFixture);

            await expect(token.connect(account).subscribe({ ...plan, price: plan.price - 1n }))
                .to.be.revertedWithCustomError(token, "PlanNotPublished");
        });

        it("Should revert when the balance does not cover the price", async function () {
            const { token, other, plan } = await loadFixture(fluentFixture);

            await expect(token.connect(other).subscribe(plan))
                .to.be.revertedWithCustomError(token, "BalanceInsufficient");
        });

        it("Should run a subscription in ETH", async function () {
            const { ether, owner, account, sentinel, provider, plan } = await loadFixture(fluentFixture);

            await ether.connect(owner).publish(plan);
            await ether.connect(account)["deposit()"]({ value: ETH_1 * 2n });
            await ether.connect(account).subscribe(plan);

            await time.increase(DAY);
            await ether.connect(sentinel).renew(plan, account);

            const earnings = 2n * (ETH_1 - fee(ETH_1));

            expect(await ether.balanceOf(account)).to.eq(0n);
            await ether.connect(owner).withdrawEarnings(provider, earnings, owner);
            await expect(ether.connect(owner).withdraw(earnings)).to.changeEtherBalance(owner, earnings);
        });
    });

    describe("renew", function () {
        it("Should revert before the grace period starts", async function () {
            const { token, account, sentinel, plan, paidUntil } = await loadFixture(subscribedFixture);

            await time.setNextBlockTimestamp(paidUntil - GRACE_PERIOD - 1n);
            await expect(token.connect(sentinel).renew(plan, account))
                .to.be.revertedWithCustomError(token, "NotRenewed")
                .withArgs(Outcome.NotDue);
        });

        it("Should pay no reward when the grace period starts", async function () {
            const { token, account, sentinel, plan, paidUntil } = await loadFixture(subscribedFixture);

            await time.setNextBlockTimestamp(paidUntil - GRACE_PERIOD);
            await token.connect(sentinel).renew(plan, account);

            expect(await token.earnedBy(sentinel)).to.deep.eq([0n, fee(plan.price)]);
        });

        it("Should pay half the reward halfway through the grace period", async function () {
            const { token, account, sentinel, plan, paidUntil } = await loadFixture(subscribedFixture);
            const reward = maxReward(plan.price) / 2n;

            await time.setNextBlockTimestamp(paidUntil - GRACE_PERIOD / 2n);
            await token.connect(sentinel).renew(plan, account);

            expect(await token.earnedBy(sentinel)).to.deep.eq([reward, fee(plan.price) - reward]);
        });

        it("Should pay the maximum reward from the end of the period on", async function () {
            for (const late of [0n, RETRY_WINDOW]) {
                const { token, account, sentinel, plan, paidUntil } = await loadFixture(subscribedFixture);
                const reward = maxReward(plan.price);

                await time.setNextBlockTimestamp(paidUntil + late);
                await token.connect(sentinel).renew(plan, account);

                expect(await token.earnedBy(sentinel)).to.deep.eq([reward, fee(plan.price) - reward]);
            }
        });

        it("Should take the price out of the wallet and credit the provider the price minus the fee", async function () {
            const { token, account, sentinel, balance, provider, plan, paidUntil } = await loadFixture(subscribedFixture);

            await time.setNextBlockTimestamp(paidUntil);
            await expect(token.connect(sentinel).renew(plan, account))
                .to.emit(token, "Transfer")
                .withArgs(account.address, await token.getAddress(), plan.price);

            expect(await token.balanceOf(account)).to.eq(balance - 2n * plan.price);
            expect(await token.balanceOf(token)).to.eq(2n * plan.price);
            expect(await token.earningsOf(provider)).to.eq(2n * (plan.price - fee(plan.price)));
        });

        it("Should move the paid period forward by exactly one interval, early or late", async function () {
            for (const offset of [-GRACE_PERIOD, 0n, RETRY_WINDOW]) {
                const { token, account, sentinel, provider, plan, paidUntil } = await loadFixture(subscribedFixture);

                await time.setNextBlockTimestamp(paidUntil + offset);
                await expect(token.connect(sentinel).renew(plan, account))
                    .to.emit(token, "Renewed")
                    .withArgs(planId(await token.getAddress(), plan), account.address, paidUntil + DAY);

                expect((await token.getSubscription(provider, account)).paidUntil).to.eq(paidUntil + DAY);
            }
        });

        it("Should revert once the retry window has passed", async function () {
            const { token, account, sentinel, plan, paidUntil } = await loadFixture(subscribedFixture);

            await time.setNextBlockTimestamp(paidUntil + RETRY_WINDOW + 1n);
            await expect(token.connect(sentinel).renew(plan, account))
                .to.be.revertedWithCustomError(token, "NotRenewed")
                .withArgs(Outcome.Lapsed);
        });

        it("Should never charge two periods in a row", async function () {
            const { token, account, sentinel, plan, paidUntil } = await loadFixture(subscribedFixture);

            // The latest moment the first can be collected is still before the next one opens
            await time.setNextBlockTimestamp(paidUntil + RETRY_WINDOW);
            await token.connect(sentinel).renew(plan, account);

            await expect(token.connect(sentinel).renew(plan, account))
                .to.be.revertedWithCustomError(token, "NotRenewed")
                .withArgs(Outcome.NotDue);
        });

        it("Should revert when the wallet does not cover the price", async function () {
            const { token, account, sentinel, balance, plan, paidUntil } = await loadFixture(subscribedFixture);

            await token.connect(account).withdraw(balance - plan.price - plan.price + 1n);

            await time.setNextBlockTimestamp(paidUntil);
            await expect(token.connect(sentinel).renew(plan, account))
                .to.be.revertedWithCustomError(token, "NotRenewed")
                .withArgs(Outcome.Unfunded);
        });

        it("Should revert on other terms than the subscription's plan", async function () {
            const { token, account, sentinel, other, plan, paidUntil } = await loadFixture(subscribedFixture);

            await time.setNextBlockTimestamp(paidUntil);

            for (const [terms, subscriber] of [[{ ...plan, price: plan.price * 2n }, account], [plan, other]] as const) {
                await expect(token.connect(sentinel).renew(terms, subscriber))
                    .to.be.revertedWithCustomError(token, "NotRenewed")
                    .withArgs(Outcome.NotSubscribed);
            }
        });
    });

    describe("renewMany", function () {
        it("Should renew the accounts that are due and skip the rest", async function () {
            const { token, account, sentinel, other, guardian, treasury, provider, plan } = await loadFixture(fluentFixture);

            // other and guardian can pay for two periods, treasury for one, and guardian cancels
            for (const [subscriber, periods] of [[other, 2n], [guardian, 2n], [treasury, 1n]] as const) {
                await token.connect(account).transfer(subscriber, plan.price * periods);
            }

            for (const subscriber of [account, other, guardian, treasury]) {
                await token.connect(subscriber).subscribe(plan);
            }

            await token.connect(guardian).cancel(provider);

            const earnings = await token.earningsOf(provider);
            const accounts = [account, other, guardian, treasury, sentinel, account].map((signer) => signer.address);
            const renewed = token.interface.getEvent("Renewed").topicHash;

            await time.increase(DAY);
            const receipt = await (await token.connect(sentinel).renewMany(plan, accounts)).wait();

            // account and other renew once, although account is listed twice
            expect(receipt!.logs.filter((log) => log.topics[0] === renewed).length).to.eq(2);
            expect(await token.earningsOf(provider)).to.eq(earnings + 2n * (plan.price - fee(plan.price)));
            expect(await token.earnedBy(sentinel)).to.deep.eq([
                2n * maxReward(plan.price),
                2n * (fee(plan.price) - maxReward(plan.price)),
            ]);
            expect(await token.balanceOf(other)).to.eq(0n);
            expect(await token.balanceOf(guardian)).to.eq(plan.price);
            expect(await token.balanceOf(treasury)).to.eq(0n);
        });

        it("Should do nothing for an empty list", async function () {
            const { token, sentinel, plan } = await loadFixture(subscribedFixture);

            await token.connect(sentinel).renewMany(plan, []);

            expect(await token.earnedBy(sentinel)).to.deep.eq([0n, 0n]);
        });
    });

    describe("switchPlan", function () {
        it("Should upgrade at once and charge the difference for the time left", async function () {
            const { token, account, balance, provider, plan, pro } = await loadFixture(tiersFixture);
            const id = planId(await token.getAddress(), pro);

            await token.connect(account).subscribe(plan);
            const opened = BigInt(await time.latest());
            const charge = ((pro.price - plan.price) * 3n) / 4n;

            await time.setNextBlockTimestamp(opened + DAY / 4n);
            await expect(token.connect(account).switchPlan(plan, pro))
                .to.emit(token, "Switched")
                .withArgs(id, account.address);

            expect(await token.getSubscription(provider, account)).to.deep.eq([id, opened + DAY, false, false]);
            expect(await token.balanceOf(account)).to.eq(balance - plan.price - charge);
            expect(await token.earningsOf(provider)).to.eq(plan.price + charge - fee(plan.price) - fee(charge));
            expect(await token.fees()).to.eq(fee(plan.price) + fee(charge));
        });

        it("Should apply a downgrade at the next renewal, at the lower price", async function () {
            const { token, account, sentinel, balance, provider, plan, pro } = await loadFixture(tiersFixture);
            const address = await token.getAddress();

            await token.connect(account).subscribe(pro);
            const paidUntil = BigInt(await time.latest()) + DAY;

            await expect(token.connect(account).switchPlan(pro, plan))
                .to.emit(token, "Downgrading")
                .withArgs(planId(address, plan), account.address);

            // Still on the plan that was paid for
            expect(await token.getSubscription(provider, account)).to.deep.eq([planId(address, pro), paidUntil, false, true]);
            expect(await token.getDowngrade(provider, account)).to.eq(planId(address, plan));
            expect(await token.balanceOf(account)).to.eq(balance - pro.price);

            await time.setNextBlockTimestamp(paidUntil);
            await expect(token.connect(sentinel).renew(pro, account))
                .to.be.revertedWithCustomError(token, "NotRenewed")
                .withArgs(Outcome.NotSubscribed);

            await token.connect(sentinel).renew(plan, account);

            expect(await token.getSubscription(provider, account)).to.deep.eq([planId(address, plan), paidUntil + DAY, false, false]);
            expect(await token.balanceOf(account)).to.eq(balance - pro.price - plan.price);
        });

        it("Should drop a recorded downgrade when switching back", async function () {
            const { token, account, balance, provider, plan, pro } = await loadFixture(tiersFixture);

            await token.connect(account).subscribe(pro);
            await token.connect(account).switchPlan(pro, plan);
            await token.connect(account).switchPlan(pro, pro);

            expect((await token.getSubscription(provider, account)).downgrading).to.eq(false);
            expect(await token.balanceOf(account)).to.eq(balance - pro.price);
        });

        it("Should revert between plans of another provider or interval", async function () {
            const { fluent, token, owner, account, other, plan, pro } = await loadFixture(tiersFixture);
            const elsewhere = providerId("fluent", other.address);

            await fluent.connect(other).openProvider("fluent");
            await token.connect(account).subscribe(plan);

            const targets: Plan[] = [{ ...pro, provider: elsewhere }, { ...pro, interval: Interval.Weekly }];

            for (const target of targets) {
                await token.connect(target.provider === elsewhere ? other : owner).publish(target);

                await expect(token.connect(account).switchPlan(plan, target))
                    .to.be.revertedWithCustomError(token, "PlanMismatch");
            }
        });

        it("Should revert to a plan that is not published", async function () {
            const { token, account, plan, pro } = await loadFixture(tiersFixture);

            await token.connect(account).subscribe(plan);

            await expect(token.connect(account).switchPlan(plan, { ...pro, price: pro.price + 1n }))
                .to.be.revertedWithCustomError(token, "PlanNotPublished");
        });

        it("Should revert without a paid subscription on the plan it leaves", async function () {
            const { token, account, other, plan, pro } = await loadFixture(tiersFixture);

            await expect(token.connect(other).switchPlan(plan, pro))
                .to.be.revertedWithCustomError(token, "SubscriptionNotActive");

            await token.connect(account).subscribe(plan);

            await expect(token.connect(account).switchPlan(pro, plan))
                .to.be.revertedWithCustomError(token, "SubscriptionNotActive");

            await time.increase(DAY);
            await expect(token.connect(account).switchPlan(plan, pro))
                .to.be.revertedWithCustomError(token, "SubscriptionNotActive");
        });
    });

    describe("cancel", function () {
        it("Should stop renewals and keep the paid period", async function () {
            const { token, account, sentinel, provider, plan, paidUntil } = await loadFixture(subscribedFixture);

            await expect(token.connect(account).cancel(provider))
                .to.emit(token, "Cancelled")
                .withArgs(provider, account.address);

            expect(await token.getSubscription(provider, account))
                .to.deep.eq([planId(await token.getAddress(), plan), paidUntil, true, false]);

            await time.setNextBlockTimestamp(paidUntil);
            await expect(token.connect(sentinel).renew(plan, account))
                .to.be.revertedWithCustomError(token, "NotRenewed")
                .withArgs(Outcome.Cancelled);
        });

        it("Should allow subscribing again once the paid period is over", async function () {
            const { token, account, provider, plan, paidUntil } = await loadFixture(subscribedFixture);

            await token.connect(account).cancel(provider);

            await expect(token.connect(account).subscribe(plan))
                .to.be.revertedWithCustomError(token, "SubscriptionActive");

            await time.setNextBlockTimestamp(paidUntil);
            await token.connect(account).subscribe(plan);

            expect(await token.getSubscription(provider, account))
                .to.deep.eq([planId(await token.getAddress(), plan), paidUntil + DAY, false, false]);
        });

        it("Should revert without a subscription to cancel", async function () {
            const { token, account, other, provider } = await loadFixture(subscribedFixture);

            await expect(token.connect(other).cancel(provider))
                .to.be.revertedWithCustomError(token, "SubscriptionDoesNotExist");

            await token.connect(account).cancel(provider);

            await expect(token.connect(account).cancel(provider))
                .to.be.revertedWithCustomError(token, "SubscriptionDoesNotExist");
        });
    });

    describe("withdrawEarnings", function () {
        it("Should pay the provider's owner in wrapped tokens", async function () {
            const { token, owner, other, provider, plan } = await loadFixture(subscribedFixture);
            const earnings = plan.price - fee(plan.price);

            await expect(token.connect(owner).withdrawEarnings(provider, earnings, other))
                .to.changeTokenBalances(token, [token, other], [-earnings, earnings]);

            expect(await token.earningsOf(provider)).to.eq(0n);
        });

        it("Should revert above the earnings", async function () {
            const { token, owner, provider, plan } = await loadFixture(subscribedFixture);

            await expect(token.connect(owner).withdrawEarnings(provider, plan.price, owner))
                .to.be.revertedWithCustomError(token, "BalanceInsufficient");
        });

        it("Should revert when not called by the provider's owner, or towards the token itself", async function () {
            const { token, owner, other, provider } = await loadFixture(subscribedFixture);

            await expect(token.connect(other).withdrawEarnings(provider, 1n, other))
                .to.be.revertedWithCustomError(token, "Unauthorized")
                .withArgs(other.address);
            await expect(token.connect(owner).withdrawEarnings(provider, 1n, token))
                .to.be.revertedWithCustomError(token, "AccountInvalid");
        });
    });

    describe("claim", function () {
        it("Should pay a sentinel its rewards in wrapped tokens", async function () {
            const { token, account, sentinel, plan, paidUntil } = await loadFixture(subscribedFixture);
            const reward = maxReward(plan.price);

            await time.setNextBlockTimestamp(paidUntil);
            await token.connect(sentinel).renew(plan, account);

            await expect(token.connect(sentinel).claim())
                .to.emit(token, "Claimed")
                .withArgs(sentinel.address, reward);

            expect(await token.balanceOf(sentinel)).to.eq(reward);
            expect(await token.earnedBy(sentinel)).to.deep.eq([0n, fee(plan.price) - reward]);
        });
    });

    describe("collect", function () {
        it("Should send the protocol's fees to the treasury, whoever calls", async function () {
            const { token, account, sentinel, other, treasury, plan, paidUntil } = await loadFixture(subscribedFixture);
            const fees = 2n * fee(plan.price) - maxReward(plan.price);

            await time.setNextBlockTimestamp(paidUntil);
            await token.connect(sentinel).renew(plan, account);

            await expect(token.connect(other).collect([sentinel.address, sentinel.address]))
                .to.changeTokenBalance(token, treasury, fees);

            expect(await token.fees()).to.eq(0n);
            expect(await token.earnedBy(sentinel)).to.deep.eq([maxReward(plan.price), 0n]);
        });
    });

    describe("pause", function () {
        it("Should stop deposits, subscribing, switching and renewals", async function () {
            const { fluent, token, ether, guardian, account, sentinel, other, plan, paidUntil } = await loadFixture(subscribedFixture);

            await fluent.connect(guardian).pause();
            await time.setNextBlockTimestamp(paidUntil);

            const calls = [
                () => token.connect(account)["deposit(uint256)"](0n),
                () => ether.connect(account)["deposit()"]({ value: 1n }),
                () => token.connect(other).subscribe(plan),
                () => token.connect(account).switchPlan(plan, plan),
                () => token.connect(sentinel).renew(plan, account),
                () => token.connect(sentinel).renewMany(plan, [account.address]),
            ];

            for (const call of calls) {
                await expect(call()).to.be.revertedWithCustomError(token, "Paused");
            }
        });

        it("Should leave withdrawing, transferring and cancelling open", async function () {
            const { fluent, token, underlying, guardian, owner, account, other, provider, plan } = await loadFixture(subscribedFixture);
            const earnings = plan.price - fee(plan.price);

            await fluent.connect(guardian).pause();

            await expect(token.connect(account).withdraw(ETH_1)).to.changeTokenBalance(underlying, account, ETH_1);
            await expect(token.connect(account).transfer(other, ETH_1)).to.changeTokenBalance(token, other, ETH_1);
            await expect(token.connect(owner).withdrawEarnings(provider, earnings, owner))
                .to.changeTokenBalance(token, owner, earnings);
            await expect(token.connect(account).cancel(provider)).to.emit(token, "Cancelled");
        });
    });

    describe("Accounting", function () {
        it("Should always hold exactly what it owes", async function () {
            const { token, underlying, treasury, owner, account, sentinel, other, guardian, provider, plan, pro } =
                await loadFixture(tiersFixture);
            const accounts = [account, other, guardian];
            const done: Record<string, number> = {};
            const topic = token.interface.getEvent("Renewed").topicHash;
            let renewed = 0;

            for (const subscriber of accounts) {
                await underlying.mint(subscriber, ETH_1 * 50n);
                await underlying.connect(subscriber).approve(token, ethers.MaxUint256);
            }

            // What the token keeps in its own balance for the provider, the sentinel and the protocol
            async function owed() {
                const earned = await token.earnedBy(sentinel);

                return (await token.fees()) + (await token.earningsOf(provider)) + earned.reward + earned.fee;
            }

            let seed = 7;
            const random = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;

            // The plan a subscriber is on, and the other one
            const address = await token.getAddress();
            const tiers = new Map([[planId(address, plan), plan], [planId(address, pro), pro]]);
            const current = async (subscriber: typeof account) =>
                tiers.get((await token.getSubscription(provider, subscriber)).plan) ?? plan;
            const opposite = (terms: Plan) => (terms === plan ? pro : plan);

            const steps: Record<string, (subscriber: typeof account) => Promise<unknown>> = {
                deposit: (subscriber) => token.connect(subscriber)["deposit(uint256)"](ETH_1 * BigInt(random(5))),
                withdraw: async (subscriber) => {
                    const balance = await token.balanceOf(subscriber);

                    return token.connect(subscriber).withdraw(balance / BigInt(2 + random(6)));
                },
                transfer: async (subscriber) => {
                    const balance = await token.balanceOf(subscriber);

                    return token.connect(subscriber).transfer(accounts[random(accounts.length)], balance / BigInt(2 + random(6)));
                },
                subscribe: (subscriber) => token.connect(subscriber).subscribe(random(2) ? plan : pro),
                switch: async (subscriber) => {
                    const from = await current(subscriber);

                    return token.connect(subscriber).switchPlan(from, random(4) ? opposite(from) : from);
                },
                cancel: (subscriber) => token.connect(subscriber).cancel(provider),
                renew: async (subscriber) => {
                    // Move into the subscriber's window, then renew everyone who is due on its terms
                    const subscription = await token.getSubscription(provider, subscriber);
                    const from = await current(subscriber);
                    const at = subscription.paidUntil - BigInt(random(Number(GRACE_PERIOD)));

                    if (at > BigInt(await time.latest())) {
                        await time.setNextBlockTimestamp(at);
                    }

                    const terms = subscription.downgrading ? opposite(from) : from;
                    const addresses = accounts.map((signer) => signer.address);
                    const receipt = await (await token.connect(sentinel).renewMany(terms, addresses)).wait();

                    renewed += receipt!.logs.filter((log) => log.topics[0] === topic).length;
                },
                payout: async () => {
                    await token.connect(sentinel).claim();
                    await token.connect(other).collect([sentinel.address]);

                    return token.connect(owner).withdrawEarnings(provider, await token.earningsOf(provider), owner);
                },
                unwrap: async () => {
                    // The sentinel, the provider's owner and the treasury turn what they were paid back into the underlying token
                    for (const paid of [sentinel, owner, treasury]) {
                        await token.connect(paid).withdraw(await token.balanceOf(paid));
                    }
                },
                wait: () => time.increase(random(6 * 3600)),
            };
            // Renewing and subscribing come up more often than the rest
            const names = [...Object.keys(steps), "renew", "renew", "subscribe"];

            for (let i = 0; i < 300; ++i) {
                const name = names[random(names.length)];

                try {
                    await steps[name](accounts[random(accounts.length)]);
                    done[name] = (done[name] ?? 0) + 1;
                } catch {
                    // A step that reverts must leave the books as they were, which the checks below cover
                }

                expect(await token.balanceOf(token), `in its own balance after step ${i}, ${name}`).to.eq(await owed());
                expect(await token.totalSupply(), `backing after step ${i}, ${name}`).to.eq(await underlying.balanceOf(token));
            }

            // The walk has to have exercised every kind of step, renewals above all
            for (const name of Object.keys(steps)) {
                expect(done[name] ?? 0, name).to.be.greaterThan(0);
            }
            expect(renewed).to.be.greaterThan(5);
        });
    });

    describe("Gas", function () {
        // Measured on this contract, with room for small changes. A renewal that grows past them fails here
        const CEILING = { alone: 63_500, batched: 17_400 };

        // Renews once so that every slot it touches is in use, then measures the next period
        async function measure(count: number) {
            const { token, underlying, account, sentinel, plan } = await fluentFixture();
            const topic = token.interface.getEvent("Renewed").topicHash;
            const accounts: string[] = [];

            await underlying.mint(account, plan.price * 10n * BigInt(count));
            await underlying.connect(account).approve(token, ethers.MaxUint256);
            await token.connect(account)["deposit(uint256)"](plan.price * 10n * BigInt(count));

            for (let i = 0; i < count; ++i) {
                const address = ethers.getAddress(ethers.keccak256(ethers.toBeHex(i + 1, 32)).slice(0, 42));
                const signer = await ethers.getImpersonatedSigner(address);

                await setBalance(address, ETH_1);
                // More than the test spends: a balance that reaches zero is refunded and hides the real cost
                await token.connect(account).transfer(address, plan.price * 10n);
                await token.connect(signer).subscribe(plan);

                accounts.push(address);
            }

            const paidUntil = BigInt(await time.latest()) + DAY;
            const renew = () => count === 1
                ? token.connect(sentinel).renew(plan, accounts[0])
                : token.connect(sentinel).renewMany(plan, accounts);

            await time.setNextBlockTimestamp(paidUntil - GRACE_PERIOD / 2n);
            await renew();

            await time.setNextBlockTimestamp(paidUntil + DAY - GRACE_PERIOD / 2n);
            const receipt = await (await renew()).wait();

            expect(receipt!.logs.filter((log) => log.topics[0] === topic).length).to.eq(count);

            return Number(receipt!.gasUsed) / count;
        }

        it("Should renew one subscription within the ceiling", async function () {
            const gas = await measure(1);

            console.log(`        a renewal sent alone: ${gas} gas`);
            expect(gas).to.be.lessThanOrEqual(CEILING.alone);
        });

        it("Should renew a batch of 50 within the ceiling", async function () {
            const gas = await measure(50);

            console.log(`        a renewal in a batch of 50: ${Math.round(gas)} gas`);
            expect(gas).to.be.lessThanOrEqual(CEILING.batched);
        });
    });
});
