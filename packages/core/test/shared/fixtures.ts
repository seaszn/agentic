import { ethers, upgrades } from "hardhat";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import type { Fluent, FluentToken, FluentTokenFactory, MockERC20 } from "+types";
import { ETH_1, Interval, providerId, type Plan } from "./utils";

export const FEE = 8_000n; // 8%
export const MAX_REWARD = 5_000n; // 5%
// The grace period and the retry window are each 10% of a plan's period
export const GRACE = 10_000n;
export const RETRY = 10_000n;
export const MIN_PRICE = ETH_1 / 100n;

export async function tokenAt(address: string): Promise<FluentToken> {
    return await ethers.getContractAt("FluentToken", address) as unknown as FluentToken;
}

// The host, the factory with the wrapped tokens of a mock USDT and of ETH, one provider with a daily plan,
// and a subscriber holding wrapped tokens
export async function fluentFixture() {
    const [governance, guardian, treasury, owner, account, sentinel, other]: HardhatEthersSigner[] = await ethers.getSigners();

    const fluent = await upgrades.deployProxy(
        await ethers.getContractFactory("Fluent"),
        [governance.address, guardian.address, treasury.address, FEE, MAX_REWARD, GRACE, RETRY],
        { kind: "uups" },
    ) as unknown as Fluent;

    const implementation = await upgrades.deployImplementation(await ethers.getContractFactory("FluentToken"), { kind: "uups" });
    const factory = await upgrades.deployProxy(
        await ethers.getContractFactory("FluentTokenFactory"),
        [await fluent.getAddress(), implementation],
        { kind: "uups" },
    ) as unknown as FluentTokenFactory;

    await fluent.connect(governance).setFactory(factory);

    const underlying = await ethers.deployContract("MockERC20", ["Tether USD", "USDT"]) as unknown as MockERC20;

    await factory.connect(governance).createToken(underlying, MIN_PRICE);
    await factory.connect(governance).createToken(ethers.ZeroAddress, MIN_PRICE);

    const token = await tokenAt(await factory.tokenOf(underlying));
    const ether = await tokenAt(await factory.tokenOf(ethers.ZeroAddress));

    const balance = ETH_1 * 100n;
    await underlying.mint(account, balance);
    await underlying.connect(account).approve(token, balance);
    await token.connect(account)["deposit(uint256)"](balance);

    const name = "fluent";
    await fluent.connect(owner).openProvider(name);

    const provider = providerId(name, owner.address);
    const plan: Plan = { provider, price: ETH_1, interval: Interval.Daily, tier: ethers.encodeBytes32String("basic") };

    await token.connect(owner).publish(plan);

    return { fluent, factory, token, ether, underlying, implementation: implementation as string, governance, guardian, treasury, owner, account, sentinel, other, balance, provider, plan };
}
