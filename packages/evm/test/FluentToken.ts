import { expect } from "chai";
import { ethers, upgrades } from "hardhat";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import type { FluentToken, MockERC20 } from "+types";

const ETH_1 = ethers.parseEther("1.0")

describe("FluentToken", function () {
    // A plain signer stands in for FluentHost, so the router-only functions can be called directly
    let host: HardhatEthersSigner;
    let account: HardhatEthersSigner;
    let receiver: HardhatEthersSigner;
    let attacker: HardhatEthersSigner;

    let underlying: MockERC20;
    let underlyingAddress: string;

    let token: FluentToken;
    let tokenAddress: string;
    let tokenSymbol: string;
    let tokenName: string;

    beforeEach(async function () {
        [host, account, receiver, attacker] = await ethers.getSigners();

        underlying = await ethers.deployContract("MockERC20", ["Tether USD", "USDT"]);
        underlyingAddress = await underlying.getAddress();

        await underlying.mint(account, ETH_1);

        tokenSymbol = `${await underlying.symbol()}.fx`;
        tokenName = `Fluent ${await underlying.symbol()}`;

        const tokenFactory = await ethers.getContractFactory("FluentToken");
        token = await upgrades.deployProxy(tokenFactory, [host.address, underlyingAddress, tokenName, tokenSymbol], {
            kind: 'uups',
            redeployImplementation: 'always'
        }) as unknown as FluentToken;
        tokenAddress = await token.getAddress();

        await underlying.connect(account).approve(tokenAddress, ETH_1);
    });

    describe("Initialization", function () {
        it("# 1.1 Should set the correct underlying address", async function () {
            expect(await token.underlying()).to.eq(underlyingAddress)
        });

        it("# 1.2 Should set the correct name", async function () {
            expect(await token.name()).to.eq(tokenName)
        });

        it("# 1.3 Should set the correct symbol", async function () {
            expect(await token.symbol()).to.eq(tokenSymbol)
        });

        it("# 1.4 Should set the correct decimals from underlying", async function () {
            expect(await token.decimals()).to.eq(await underlying.decimals());
        });

        it("# 1.5 Should set initial totalSupply of zero", async function () {
            expect(await token.totalSupply()).to.eq(0);
        });

        it("# 1.6 Should set the host", async function () {
            expect(await token.host()).to.eq(host.address);
        });
    });

    describe("Deposits and withdrawals", function () {
        it("# 2.1 Should allow account to deposit and mint", async function () {
            await token.connect(account).depositFor(account, ETH_1);

            expect(await token.balanceOf(account)).to.eq(ETH_1);
            expect(await token.totalSupply()).to.eq(ETH_1);
            expect(await underlying.balanceOf(tokenAddress)).to.eq(ETH_1);
        });

        it("# 2.2 Should allow account to burn and withdraw balance", async function () {
            await token.connect(account).depositFor(account, ETH_1);
            await token.connect(account).withdrawTo(account, ETH_1);

            expect(await token.balanceOf(account)).to.eq(0);
            expect(await underlying.balanceOf(account)).to.eq(ETH_1);
        });

        it("# 2.3 Should revert if withdraw amount exceeds account balance", async function () {
            const balance = ETH_1;
            const amount = ETH_1 + 1n;

            await token.connect(account).depositFor(account, balance);

            await expect(token.connect(account).withdrawTo(account, amount))
                .to.be.revertedWithCustomError(token, "ERC20InsufficientBalance")
                .withArgs(account.address, balance, amount);
        });
    });

    describe("Transactions", function () {
        const value = ethers.parseEther("0.5");
        const fee = ethers.parseEther("0.1");
        const reward = ethers.parseEther("0.2");

        beforeEach(async function () {
            await token.connect(account).depositFor(account, ETH_1);
        });

        it("# 3.1 Should transfer value minus fee and burn the fee", async function () {
            await token.connect(host).transact(account, receiver, value, fee);

            expect(await token.balanceOf(account)).to.eq(ETH_1 - value);
            expect(await token.balanceOf(receiver)).to.eq(value - fee);
            expect(await token.totalSupply()).to.eq(ETH_1 - fee);
        });

        it("# 3.2 Should pay value, reward and fee on behalf of a processor", async function () {
            await token.connect(host).transactFor(attacker, account, receiver, value, reward, fee);

            expect(await token.balanceOf(account)).to.eq(ETH_1 - value - reward - fee);
            expect(await token.balanceOf(receiver)).to.eq(value);
            expect(await token.balanceOf(attacker)).to.eq(reward);
            expect(await token.totalSupply()).to.eq(ETH_1 - fee);
        });

        it("# 3.3 Should report burned fees as totalFeed", async function () {
            await token.connect(host).transact(account, receiver, value, fee);

            expect(await token.totalFeed()).to.eq(fee);
        });

        it("# 3.4 Should revert transact when not called by the host", async function () {
            await expect(token.connect(attacker).transact(account, attacker, value, 0))
                .to.be.revertedWithCustomError(token, "UnauthorizedRouter");
        });

        it("# 3.5 Should revert transactFor when not called by the host", async function () {
            await expect(token.connect(attacker).transactFor(attacker, account, attacker, value, reward, fee))
                .to.be.revertedWithCustomError(token, "UnauthorizedRouter");
        });
    });
})
