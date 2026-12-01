import { ethers, upgrades } from "hardhat";
import type { FluentHost, FluentProvider, FluentToken, MockERC20 } from "+types";
import { ETH_1, Interval, bucketTag, providerId, type Bucket, type Endpoint } from "./utils";

export const GRACE_PERIOD = 60n * 60n; // 1 hour
export const MIN_REWARD = 1_000n; // 1%
export const MAX_REWARD = 5_000n; // 5%
export const FEE = 8_000n; // 8%, FluentHost.FEE

async function deployUnderlying(): Promise<MockERC20> {
    return await ethers.deployContract("MockERC20", ["Tether USD", "USDT"]);
}

async function deployToken(host: string, underlying: MockERC20): Promise<FluentToken> {
    const symbol = await underlying.symbol();
    const factory = await ethers.getContractFactory("FluentToken");

    return await upgrades.deployProxy(factory, [host, await underlying.getAddress(), `Fluent ${symbol}`, `${symbol}.fx`], {
        kind: "uups",
    }) as unknown as FluentToken;
}

async function deployProvider(): Promise<FluentProvider> {
    const factory = await ethers.getContractFactory("FluentProvider");

    return await upgrades.deployProxy(factory, [], { kind: "uups" }) as unknown as FluentProvider;
}

// FluentToken with a plain signer as host, so router-only functions can be called directly
export async function tokenFixture() {
    const [host, account, receiver, attacker] = await ethers.getSigners();

    const underlying = await deployUnderlying();
    const token = await deployToken(host.address, underlying);

    await underlying.mint(account, ETH_1);
    await underlying.connect(account).approve(token, ETH_1);

    return { token, underlying, host, account, receiver, attacker };
}

export async function providerFixture() {
    const [owner, other] = await ethers.getSigners();
    const provider = await deployProvider();

    return { provider, owner, other };
}

// The full system: a provider with one daily endpoint, and a subscriber holding wrapped tokens
export async function hostFixture() {
    const [owner, account, processor, other] = await ethers.getSigners();

    const provider = await deployProvider();
    const factory = await ethers.getContractFactory("FluentHost");
    const host = await upgrades.deployProxy(factory, [GRACE_PERIOD, MIN_REWARD, MAX_REWARD, ethers.ZeroAddress, await provider.getAddress()], {
        kind: "uups",
    }) as unknown as FluentHost;

    const underlying = await deployUnderlying();
    const token = await deployToken(await host.getAddress(), underlying);

    const balance = ETH_1 * 10n;
    await underlying.mint(account, balance);
    await underlying.connect(account).approve(token, balance);
    await token.connect(account).depositFor(account, balance);

    const name = "fluent";
    const bucket: Bucket = { name: "daily", interval: Interval.Daily };
    const endpoint: Endpoint = { amount: ETH_1, token: await token.getAddress(), bucket: bucketTag(bucket) };

    await provider.connect(owner).openProvider(name, [bucket], [endpoint]);

    return {
        host,
        provider,
        token,
        owner,
        account,
        processor,
        other,
        balance,
        endpoint,
        providerId: providerId(name, owner.address),
    };
}
