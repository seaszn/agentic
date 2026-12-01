import { expect } from "chai";
import { ethers, upgrades } from "hardhat";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";
import { FEE, GRACE, MAX_REWARD, MIN_PRICE, RETRY, fluentFixture, tokenAt } from "./shared/fixtures";
import { ETH_1 } from "./shared/utils";

const ETH = ethers.ZeroAddress;

describe("FluentTokenFactory", function () {
    describe("Initialization", function () {
        it("Should set the configuration", async function () {
            const { fluent, factory, implementation } = await loadFixture(fluentFixture);

            expect(await factory.host()).to.eq(await fluent.getAddress());
            expect(await factory.implementation()).to.eq(implementation);
        });

        it("Should not initialize twice, nor the implementation", async function () {
            const { factory, implementation, other } = await loadFixture(fluentFixture);
            const logic = await ethers.getContractAt(
                "FluentTokenFactory",
                await upgrades.erc1967.getImplementationAddress(await factory.getAddress()),
            );

            for (const target of [factory, logic]) {
                await expect(target.initialize(other, implementation))
                    .to.be.revertedWithCustomError(factory, "InvalidInitialization");
            }
        });
    });

    describe("createToken", function () {
        it("Should deploy the wrapped token of an underlying token", async function () {
            const { fluent, factory, token, underlying } = await loadFixture(fluentFixture);

            expect(await token.name()).to.eq("Fluent Tether USD");
            expect(await token.symbol()).to.eq("USDT.fl");
            expect(await token.decimals()).to.eq(await underlying.decimals());
            expect(await token.underlying()).to.eq(await underlying.getAddress());
            expect(await token.host()).to.eq(await fluent.getAddress());
            expect(await token.factory()).to.eq(await factory.getAddress());
            expect(await token.minPrice()).to.eq(MIN_PRICE);
            expect(await token.getSettings()).to.deep.eq([false, FEE, MAX_REWARD, GRACE, RETRY]);

            expect(await factory.tokenOf(underlying)).to.eq(await token.getAddress());
            expect(await factory.whitelisted(token)).to.eq(true);
            expect(await factory.whitelisted(underlying)).to.eq(false);
        });

        it("Should deploy the wrapped token of ETH", async function () {
            const { factory, token, ether } = await loadFixture(fluentFixture);

            expect(await ether.name()).to.eq("Fluent Ether");
            expect(await ether.symbol()).to.eq("ETH.fl");
            expect(await ether.decimals()).to.eq(18n);
            expect(await ether.underlying()).to.eq(ETH);

            expect(await factory.getTokens()).to.deep.eq([await token.getAddress(), await ether.getAddress()]);
        });

        it("Should announce the token", async function () {
            const { factory, governance } = await loadFixture(fluentFixture);
            const dai = await ethers.deployContract("MockERC20", ["Dai Stablecoin", "DAI"]);

            await expect(factory.connect(governance).createToken(dai, MIN_PRICE)).to.emit(factory, "TokenCreated");
            expect(await (await tokenAt(await factory.tokenOf(dai))).symbol()).to.eq("DAI.fl");
        });

        it("Should revert if the underlying token already has one", async function () {
            const { factory, underlying, governance } = await loadFixture(fluentFixture);

            for (const wrapped of [await underlying.getAddress(), ETH]) {
                await expect(factory.connect(governance).createToken(wrapped, MIN_PRICE))
                    .to.be.revertedWithCustomError(factory, "TokenAlreadyExists");
            }
        });
    });

    describe("setMinPrice", function () {
        it("Should change a token's minimum price", async function () {
            const { factory, token, ether, governance } = await loadFixture(fluentFixture);

            await expect(factory.connect(governance).setMinPrice(token, ETH_1))
                .to.emit(factory, "MinPriceChanged")
                .withArgs(await token.getAddress(), ETH_1);

            expect(await token.minPrice()).to.eq(ETH_1);
            expect(await ether.minPrice()).to.eq(MIN_PRICE);
        });

        it("Should revert for a token the factory did not create", async function () {
            const { factory, underlying, governance } = await loadFixture(fluentFixture);

            await expect(factory.connect(governance).setMinPrice(underlying, ETH_1))
                .to.be.revertedWithCustomError(factory, "TokenDoesNotExist");
        });
    });

    describe("upgradeTokens", function () {
        it("Should move every token to the new code and keep what they hold", async function () {
            const { factory, token, ether, governance, account, balance } = await loadFixture(fluentFixture);
            const next = await ethers.deployContract("FluentToken");

            await expect(factory.connect(governance).upgradeTokens(next))
                .to.emit(factory, "ImplementationChanged")
                .withArgs(await next.getAddress());

            for (const wrapped of [token, ether]) {
                expect(await upgrades.erc1967.getImplementationAddress(await wrapped.getAddress())).to.eq(await next.getAddress());
            }

            expect(await factory.implementation()).to.eq(await next.getAddress());
            expect(await token.balanceOf(account)).to.eq(balance);
        });

        it("Should pass the storage check of the upgrades plugin", async function () {
            const token = await ethers.getContractFactory("FluentToken");

            await upgrades.validateUpgrade(token, token, { kind: "uups" });
        });
    });

    describe("configure", function () {
        it("Should take settings from the host only", async function () {
            const { factory, governance } = await loadFixture(fluentFixture);
            const settings = { paused: true, fee: 0n, maxReward: 0n, grace: 0n, retry: 0n };

            await expect(factory.connect(governance).configure(settings))
                .to.be.revertedWithCustomError(factory, "UnauthorizedRouter");
        });
    });

    describe("Governance", function () {
        it("Should revert when not called by the host's governance", async function () {
            const { factory, token, other } = await loadFixture(fluentFixture);

            const calls = [
                () => factory.connect(other).createToken(other, MIN_PRICE),
                () => factory.connect(other).setMinPrice(token, 0n),
                () => factory.connect(other).upgradeTokens(other),
                () => factory.connect(other).upgradeToAndCall(other, "0x"),
            ];

            for (const call of calls) {
                await expect(call()).to.be.revertedWithCustomError(factory, "Unauthorized").withArgs(other.address);
            }
        });

        it("Should upgrade through governance, and pass the plugin's storage check", async function () {
            const { factory, token, governance } = await loadFixture(fluentFixture);
            const next = await ethers.deployContract("FluentTokenFactory");

            await upgrades.validateUpgrade(await factory.getAddress(), await ethers.getContractFactory("FluentTokenFactory"), { kind: "uups" });
            await factory.connect(governance).upgradeToAndCall(next, "0x");

            expect(await upgrades.erc1967.getImplementationAddress(await factory.getAddress())).to.eq(await next.getAddress());
            expect(await factory.whitelisted(token)).to.eq(true);
        });
    });
});
