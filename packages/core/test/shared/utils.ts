import { ethers } from "hardhat";

const coder = ethers.AbiCoder.defaultAbiCoder();

export const ETH_1 = ethers.parseEther("1.0");

// Mirrors contracts/libraries/Interval.sol
export enum Interval {
    Daily,
    Weekly,
    Monthly,
    Quarterly,
    Annually,
}

// Mirrors FluentToken.Outcome
export enum Outcome {
    Renewed,
    NotSubscribed,
    Cancelled,
    NotDue,
    Lapsed,
    Unfunded,
}

export type Plan = { provider: string; price: bigint; interval: Interval; tier: string };

// Mirrors ProviderUtils.id
export function providerId(name: string, owner: string): string {
    return ethers.keccak256(coder.encode(["address", "string"], [owner, name]));
}

// Mirrors FluentToken._id
export function planId(token: string, plan: Plan): string {
    const terms = coder.encode(
        ["address", "bytes32", "uint256", "uint8", "bytes32"],
        [token, plan.provider, plan.price, plan.interval, plan.tier],
    );

    return ethers.keccak256(terms).slice(0, 42);
}
