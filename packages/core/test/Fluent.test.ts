import { expect } from "chai";
import { ethers, upgrades } from "hardhat";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";
import { FEE, GRACE, MAX_REWARD, MIN_PRICE, RETRY, fluentFixture, tokenAt } from "./shared/fixtures";
import { providerId } from "./shared/utils";

describe("Fluent", function () {
    describe("Initialization", function () {
        it("Should set the configuration", async function () {
            const { fluent, factory, governance, guardian, treasury } = await loadFixture(fluentFixture);

            expect(await fluent.getSettings()).to.deep.eq([false, FEE, MAX_REWARD, GRACE, RETRY]);
            expect(await fluent.governance()).to.eq(governance.address);
            expect(await fluent.guardian()).to.eq(guardian.address);
            expect(await fluent.treasury()).to.eq(treasury.address);
            expect(await fluent.factory()).to.eq(await factory.getAddress());
        });

        it("Should not initialize twice, nor the implementation", async function () {
            const { fluent, other } = await loadFixture(fluentFixture);
            const logic = await ethers.getContractAt(
                "Fluent",
                await upgrades.erc1967.getImplementationAddress(await fluent.getAddress()),
            );

            for (const target of [fluent, logic]) {
                await expect(target.initialize(other, other, other, FEE, MAX_REWARD, GRACE, RETRY))
                    .to.be.revertedWithCustomError(fluent, "InvalidInitialization");
            }
        });
    });

    describe("setFactory", function () {
        it("Should take a factory once", async function () {
            const { fluent, governance, other } = await loadFixture(fluentFixture);

            await expect(fluent.connect(governance).setFactory(other))
                .to.be.revertedWithCustomError(fluent, "FactoryAlreadySet");
        });

        it("Should change settings and pause before a factory is set", async function () {
            const [governance, guardian, treasury] = await ethers.getSigners();
            const fluent = await upgrades.deployProxy(
                await ethers.getContractFactory("Fluent"),
                [governance.address, guardian.address, treasury.address, FEE, MAX_REWARD, GRACE, RETRY],
                { kind: "uups" },
            );

            await fluent.connect(governance).getFunction("setSettings")(FEE, MAX_REWARD, GRACE, 0n);
            await fluent.connect(guardian).getFunction("pause")();

            expect(await fluent.getFunction("getSettings")()).to.deep.eq([true, FEE, MAX_REWARD, GRACE, 0n]);
        });
    });

    describe("openProvider", function () {
        it("Should store the provider", async function () {
            const { fluent, owner, provider } = await loadFixture(fluentFixture);

            expect(await fluent.getProvider(provider)).to.deep.eq(["fluent", owner.address]);
            expect(await fluent.ownerOf(provider)).to.eq(owner.address);
        });

        it("Should revert if the provider already exists", async function () {
            const { fluent, owner } = await loadFixture(fluentFixture);

            await expect(fluent.connect(owner).openProvider("fluent"))
                .to.be.revertedWithCustomError(fluent, "ProviderAlreadyExists");
        });

        it("Should revert on an empty or too long name", async function () {
            const { fluent } = await loadFixture(fluentFixture);

            await expect(fluent.openProvider("")).to.be.revertedWithCustomError(fluent, "ProviderNameInvalid");
            await expect(fluent.openProvider("x".repeat(33))).to.be.revertedWithCustomError(fluent, "ProviderNameInvalid");
        });
    });

    describe("transferProvider", function () {
        it("Should hand the provider to the new owner", async function () {
            const { fluent, owner, other, provider } = await loadFixture(fluentFixture);

            await expect(fluent.connect(owner).transferProvider(provider, other))
                .to.emit(fluent, "ProviderTransferred")
                .withArgs(provider, other.address);

            expect(await fluent.ownerOf(provider)).to.eq(other.address);
        });

        it("Should revert when not called by the owner", async function () {
            const { fluent, other, provider } = await loadFixture(fluentFixture);

            await expect(fluent.connect(other).transferProvider(provider, other))
                .to.be.revertedWithCustomError(fluent, "Unauthorized")
                .withArgs(other.address);
        });

        it("Should revert for an unknown provider", async function () {
            const { fluent, other } = await loadFixture(fluentFixture);

            await expect(fluent.connect(other).transferProvider(providerId("unknown", other.address), other))
                .to.be.revertedWithCustomError(fluent, "ProviderDoesNotExist");
        });
    });

    describe("setSettings", function () {
        it("Should change the settings of every token, within their limits", async function () {
            const { fluent, token, ether, governance } = await loadFixture(fluentFixture);

            await expect(fluent.connect(governance).setSettings(10_000n, 10_000n, 49_999n, 49_999n))
                .to.emit(fluent, "SettingsChanged")
                .withArgs(10_000n, 10_000n, 49_999n, 49_999n);

            for (const target of [fluent, token, ether]) {
                expect(await target.getSettings()).to.deep.eq([false, 10_000n, 10_000n, 49_999n, 49_999n]);
            }

            // A fee above the maximum, a reward above the fee, and a window of half the period
            const invalid = [[10_001n, 0n, 0n, 0n], [8_000n, 8_001n, 0n, 0n], [8_000n, 5_000n, 50_000n, 0n], [8_000n, 5_000n, 0n, 50_000n]];

            for (const [fee, reward, grace, retry] of invalid) {
                await expect(fluent.connect(governance).setSettings(fee, reward, grace, retry))
                    .to.be.revertedWithCustomError(fluent, "SettingsInvalid");
            }
        });

        it("Should keep a pause when the settings change", async function () {
            const { fluent, token, governance, guardian } = await loadFixture(fluentFixture);

            await fluent.connect(guardian).pause();
            await fluent.connect(governance).setSettings(FEE, MAX_REWARD, GRACE, RETRY);

            expect((await token.getSettings()).paused).to.eq(true);
        });
    });

    describe("pause", function () {
        it("Should let the guardian pause every token and only governance lift it", async function () {
            const { fluent, token, ether, governance, guardian, other } = await loadFixture(fluentFixture);

            await expect(fluent.connect(other).pause())
                .to.be.revertedWithCustomError(fluent, "Unauthorized")
                .withArgs(other.address);

            await expect(fluent.connect(guardian).pause()).to.emit(fluent, "PauseChanged").withArgs(true);

            for (const target of [fluent, token, ether]) {
                expect((await target.getSettings()).paused).to.eq(true);
            }

            await expect(fluent.connect(guardian).unpause())
                .to.be.revertedWithCustomError(fluent, "Unauthorized")
                .withArgs(guardian.address);

            await fluent.connect(governance).unpause();

            for (const target of [fluent, token, ether]) {
                expect((await target.getSettings()).paused).to.eq(false);
            }
        });

        it("Should give a token created during a pause the pause as well", async function () {
            const { fluent, factory, governance, guardian } = await loadFixture(fluentFixture);
            const dai = await ethers.deployContract("MockERC20", ["Dai Stablecoin", "DAI"]);

            await fluent.connect(guardian).pause();
            await factory.connect(governance).createToken(dai, MIN_PRICE);

            expect((await (await tokenAt(await factory.tokenOf(dai))).getSettings()).paused).to.eq(true);
        });
    });

    describe("Governance", function () {
        it("Should revert when not called by governance", async function () {
            const { fluent, other } = await loadFixture(fluentFixture);

            const calls = [
                () => fluent.connect(other).setSettings(FEE, MAX_REWARD, GRACE, RETRY),
                () => fluent.connect(other).setFactory(other),
                () => fluent.connect(other).setGovernance(other),
                () => fluent.connect(other).setGuardian(other),
                () => fluent.connect(other).setTreasury(other),
                () => fluent.connect(other).unpause(),
                () => fluent.connect(other).upgradeToAndCall(other, "0x"),
            ];

            for (const call of calls) {
                await expect(call()).to.be.revertedWithCustomError(fluent, "Unauthorized").withArgs(other.address);
            }
        });

        it("Should hand over governance, the guardian and the treasury", async function () {
            const { fluent, factory, governance, other } = await loadFixture(fluentFixture);

            await fluent.connect(governance).setGuardian(other);
            await fluent.connect(governance).setTreasury(other);
            await fluent.connect(governance).setGovernance(other);

            expect(await fluent.guardian()).to.eq(other.address);
            expect(await fluent.treasury()).to.eq(other.address);
            expect(await fluent.governance()).to.eq(other.address);

            // The factory follows the host's governance
            await expect(factory.connect(governance).setMinPrice(await factory.tokenOf(ethers.ZeroAddress), 0n))
                .to.be.revertedWithCustomError(factory, "Unauthorized");
            await factory.connect(other).setMinPrice(await factory.tokenOf(ethers.ZeroAddress), 0n);
        });

        it("Should upgrade through governance, and pass the plugin's storage check", async function () {
            const { fluent, factory, governance, provider, owner } = await loadFixture(fluentFixture);
            const next = await ethers.deployContract("Fluent");

            await upgrades.validateUpgrade(await fluent.getAddress(), await ethers.getContractFactory("Fluent"), { kind: "uups" });
            await fluent.connect(governance).upgradeToAndCall(next, "0x");

            expect(await upgrades.erc1967.getImplementationAddress(await fluent.getAddress())).to.eq(await next.getAddress());
            expect(await fluent.ownerOf(provider)).to.eq(owner.address);
            expect(await fluent.factory()).to.eq(await factory.getAddress());
        });
    });
});
