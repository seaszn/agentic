import { expect } from "chai";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import { FEE, GRACE_PERIOD, MAX_REWARD, MIN_REWARD, hostFixture } from "./shared/fixtures";
import { channelId, endpointTag } from "./shared/utils";

const DAY = 24n * 60n * 60n;

describe("FluentHost", function () {
    async function openedFixture() {
        const fixture = await hostFixture();
        const { host, account, providerId, endpoint } = fixture;

        await host.connect(account).openChannel(providerId, endpointTag(endpoint));

        return { ...fixture, opened: BigInt(await time.latest()), id: channelId(providerId, account.address) };
    }

    describe("Initialization", function () {
        it("Should set the configuration", async function () {
            const { host, provider } = await loadFixture(hostFixture);

            expect(await host.gracePeriod()).to.eq(GRACE_PERIOD);
            expect(await host.minReward()).to.eq(MIN_REWARD);
            expect(await host.maxReward()).to.eq(MAX_REWARD);
            expect(await host.getFunction("provider")()).to.eq(await provider.getAddress());
        });
    });

    describe("openChannel", function () {
        it("Should store the channel", async function () {
            const { host, account, providerId, endpoint, id, opened } = await loadFixture(openedFixture);
            const channel = await host.getChannel(id);

            expect(channel.provider).to.eq(providerId);
            expect(channel.account).to.eq(account.address);
            expect(channel.endpoint).to.eq(endpointTag(endpoint));
            expect(channel.expired).to.eq(opened + DAY);
        });

        it("Should charge the endpoint amount and burn the fee", async function () {
            const { token, owner, account, balance, endpoint } = await loadFixture(openedFixture);
            const fee = (endpoint.amount * FEE) / 100_000n;

            expect(await token.balanceOf(account)).to.eq(balance - endpoint.amount);
            expect(await token.balanceOf(owner)).to.eq(endpoint.amount - fee);
            expect(await token.totalSupply()).to.eq(balance - fee);
        });

        it("Should revert if the channel already exists", async function () {
            const { host, account, providerId, endpoint } = await loadFixture(openedFixture);

            await expect(host.connect(account).openChannel(providerId, endpointTag(endpoint)))
                .to.be.revertedWithCustomError(host, "ChannelAlreadyExists");
        });
    });

    describe("closeChannel", function () {
        it("Should remove the channel", async function () {
            const { host, account, id } = await loadFixture(openedFixture);

            await host.connect(account).closeChannel(id);

            await expect(host.getChannel(id)).to.be.revertedWithCustomError(host, "ChannelDoesNotExist");
        });

        it("Should revert when not called by the subscriber", async function () {
            const { host, other, id } = await loadFixture(openedFixture);

            await expect(host.connect(other).closeChannel(id))
                .to.be.revertedWithCustomError(host, "ChannelUnauthorized")
                .withArgs(other.address);
        });

        it("Should revert for an unknown channel", async function () {
            const { host, account, other, providerId } = await loadFixture(openedFixture);

            await expect(host.connect(account).closeChannel(channelId(providerId, other.address)))
                .to.be.revertedWithCustomError(host, "ChannelDoesNotExist");
        });
    });

    describe("processChannel", function () {
        it("Should revert before the grace period starts", async function () {
            const { host, processor, id } = await loadFixture(openedFixture);

            await expect(host.connect(processor).processChannel(id))
                .to.be.revertedWithCustomError(host, "ChannelLocked");
        });

        it("Should pay the minimum reward at the start of the grace period", async function () {
            const { host, token, owner, account, processor, endpoint, id, opened } = await loadFixture(openedFixture);
            const expired = opened + DAY;
            const before = await token.balanceOf(account);
            const ownerBefore = await token.balanceOf(owner);

            await time.setNextBlockTimestamp(expired - GRACE_PERIOD);
            await host.connect(processor).processChannel(id);

            const fee = (endpoint.amount * FEE) / 100_000n;
            const reward = (endpoint.amount * MIN_REWARD) / 100_000n;

            expect(await token.balanceOf(processor)).to.eq(reward);
            expect(await token.balanceOf(owner)).to.eq(ownerBefore + endpoint.amount - fee);
            expect(await token.balanceOf(account)).to.eq(before - endpoint.amount - reward);
        });

        it("Should pay the maximum reward at expiry", async function () {
            const { host, token, processor, endpoint, id, opened } = await loadFixture(openedFixture);

            await time.setNextBlockTimestamp(opened + DAY);
            await host.connect(processor).processChannel(id);

            expect(await token.balanceOf(processor)).to.eq((endpoint.amount * MAX_REWARD) / 100_000n);
        });

        it("Should move the expiry forward by one interval", async function () {
            const { host, processor, id, opened } = await loadFixture(openedFixture);

            await time.setNextBlockTimestamp(opened + DAY - GRACE_PERIOD);
            await host.connect(processor).processChannel(id);

            expect((await host.getChannel(id)).expired).to.eq(opened + 2n * DAY);
        });

        it("Should revert for an unknown channel", async function () {
            const { host, processor, other, providerId } = await loadFixture(openedFixture);

            await expect(host.connect(processor).processChannel(channelId(providerId, other.address)))
                .to.be.revertedWithCustomError(host, "ChannelDoesNotExist");
        });
    });
});
