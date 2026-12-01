import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";
import { tokenFixture } from "./shared/fixtures";
import { ETH_1 } from "./shared/utils";

describe("FluentToken", function () {
    describe("Initialization", function () {
        it("Should set the underlying token", async function () {
            const { token, underlying } = await loadFixture(tokenFixture);

            expect(await token.underlying()).to.eq(await underlying.getAddress());
        });

        it("Should derive name and symbol from the underlying", async function () {
            const { token } = await loadFixture(tokenFixture);

            expect(await token.name()).to.eq("Fluent USDT");
            expect(await token.symbol()).to.eq("USDT.fx");
        });

        it("Should use the decimals of the underlying", async function () {
            const { token, underlying } = await loadFixture(tokenFixture);

            expect(await token.decimals()).to.eq(await underlying.decimals());
        });

        it("Should start with a totalSupply of zero", async function () {
            const { token } = await loadFixture(tokenFixture);

            expect(await token.totalSupply()).to.eq(0);
        });

        it("Should set the host", async function () {
            const { token, host } = await loadFixture(tokenFixture);

            expect(await token.host()).to.eq(host.address);
        });
    });

    describe("Deposits and withdrawals", function () {
        it("Should mint on deposit", async function () {
            const { token, underlying, account } = await loadFixture(tokenFixture);

            await token.connect(account).depositFor(account, ETH_1);

            expect(await token.balanceOf(account)).to.eq(ETH_1);
            expect(await token.totalSupply()).to.eq(ETH_1);
            expect(await underlying.balanceOf(token)).to.eq(ETH_1);
        });

        it("Should burn and return the underlying on withdraw", async function () {
            const { token, underlying, account } = await loadFixture(tokenFixture);

            await token.connect(account).depositFor(account, ETH_1);
            await token.connect(account).withdrawTo(account, ETH_1);

            expect(await token.balanceOf(account)).to.eq(0);
            expect(await underlying.balanceOf(account)).to.eq(ETH_1);
        });

        it("Should revert if withdraw amount exceeds balance", async function () {
            const { token, account } = await loadFixture(tokenFixture);
            const amount = ETH_1 + 1n;

            await token.connect(account).depositFor(account, ETH_1);

            await expect(token.connect(account).withdrawTo(account, amount))
                .to.be.revertedWithCustomError(token, "ERC20InsufficientBalance")
                .withArgs(account.address, ETH_1, amount);
        });
    });

    describe("Transactions", function () {
        const value = ethers.parseEther("0.5");
        const fee = ethers.parseEther("0.1");
        const reward = ethers.parseEther("0.2");

        async function depositedFixture() {
            const fixture = await tokenFixture();
            await fixture.token.connect(fixture.account).depositFor(fixture.account, ETH_1);

            return fixture;
        }

        it("Should transfer value minus fee and burn the fee", async function () {
            const { token, host, account, receiver } = await loadFixture(depositedFixture);

            await token.connect(host).transact(account, receiver, value, fee);

            expect(await token.balanceOf(account)).to.eq(ETH_1 - value);
            expect(await token.balanceOf(receiver)).to.eq(value - fee);
            expect(await token.totalSupply()).to.eq(ETH_1 - fee);
        });

        it("Should pay value, reward and fee on behalf of a processor", async function () {
            const { token, host, account, receiver, attacker } = await loadFixture(depositedFixture);

            await token.connect(host).transactFor(attacker, account, receiver, value, reward, fee);

            expect(await token.balanceOf(account)).to.eq(ETH_1 - value - reward - fee);
            expect(await token.balanceOf(receiver)).to.eq(value);
            expect(await token.balanceOf(attacker)).to.eq(reward);
            expect(await token.totalSupply()).to.eq(ETH_1 - fee);
        });

        it("Should report burned fees as totalFeed", async function () {
            const { token, host, account, receiver } = await loadFixture(depositedFixture);

            await token.connect(host).transact(account, receiver, value, fee);

            expect(await token.totalFeed()).to.eq(fee);
        });

        it("Should revert transact when not called by the host", async function () {
            const { token, account, attacker } = await loadFixture(depositedFixture);

            await expect(token.connect(attacker).transact(account, attacker, value, 0))
                .to.be.revertedWithCustomError(token, "UnauthorizedRouter");
        });

        it("Should revert transactFor when not called by the host", async function () {
            const { token, account, attacker } = await loadFixture(depositedFixture);

            await expect(token.connect(attacker).transactFor(attacker, account, attacker, value, reward, fee))
                .to.be.revertedWithCustomError(token, "UnauthorizedRouter");
        });
    });
});
