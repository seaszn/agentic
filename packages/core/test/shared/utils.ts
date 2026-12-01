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

export type Bucket = { name: string; interval: Interval };
export type Endpoint = { amount: bigint; token: string; bucket: string };

// Mirrors BucketUtils.tag
export function bucketTag(bucket: Bucket): string {
    return ethers.keccak256(coder.encode(["string", "uint8"], [bucket.name, bucket.interval])).slice(0, 10);
}

// Mirrors EndpointUtils.tag
export function endpointTag(endpoint: Endpoint): string {
    return ethers.keccak256(coder.encode(["address", "bytes4"], [endpoint.token, endpoint.bucket])).slice(0, 10);
}

// Mirrors ProviderUtils.id
export function providerId(name: string, owner: string): string {
    return ethers.keccak256(coder.encode(["address", "string"], [owner, name]));
}

// Mirrors the id FluentHost.openChannel derives
export function channelId(provider: string, account: string): string {
    return ethers.keccak256(coder.encode(["bytes32", "address"], [provider, account]));
}
