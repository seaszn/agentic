import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";
import { providerFixture } from "./shared/fixtures";
import { ETH_1, Interval, bucketTag, endpointTag, providerId, type Bucket, type Endpoint } from "./shared/utils";

const NAME = "fluent";
const TOKEN = "0x0000000000000000000000000000000000000001";
const DAILY: Bucket = { name: "daily", interval: Interval.Daily };
const MONTHLY: Bucket = { name: "monthly", interval: Interval.Monthly };
const ENDPOINT: Endpoint = { amount: ETH_1, token: TOKEN, bucket: bucketTag(DAILY) };

describe("FluentProvider", function () {
    async function openedFixture() {
        const fixture = await providerFixture();
        await fixture.provider.connect(fixture.owner).openProvider(NAME, [DAILY], [ENDPOINT]);

        return { ...fixture, id: providerId(NAME, fixture.owner.address) };
    }

    describe("openProvider", function () {
        it("Should store the provider with its buckets and endpoints", async function () {
            const { provider, owner, id } = await loadFixture(openedFixture);

            expect(await provider.getProvider(id)).to.deep.eq([NAME, owner.address]);
            expect(await provider.getProviderBuckets(id)).to.deep.eq([bucketTag(DAILY)]);
            expect(await provider.getProviderEndpoints(id)).to.deep.eq([endpointTag(ENDPOINT)]);
        });

        it("Should revert without buckets", async function () {
            const { provider } = await loadFixture(providerFixture);

            await expect(provider.openProvider(NAME, [], []))
                .to.be.revertedWithCustomError(provider, "ProviderBucketsInvalid");
        });

        it("Should revert on an empty or too long name", async function () {
            const { provider } = await loadFixture(providerFixture);

            await expect(provider.openProvider("", [DAILY], []))
                .to.be.revertedWithCustomError(provider, "ProviderNameInvalid");
            await expect(provider.openProvider("x".repeat(33), [DAILY], []))
                .to.be.revertedWithCustomError(provider, "ProviderNameInvalid");
        });

        it("Should revert if the provider already exists", async function () {
            const { provider, owner } = await loadFixture(openedFixture);

            await expect(provider.connect(owner).openProvider(NAME, [DAILY], []))
                .to.be.revertedWithCustomError(provider, "ProviderAlreadyExists");
        });

        it("Should revert on a duplicate bucket", async function () {
            const { provider } = await loadFixture(providerFixture);

            await expect(provider.openProvider(NAME, [DAILY, DAILY], []))
                .to.be.revertedWithCustomError(provider, "BucketAlreadyExists");
        });

        it("Should revert on an endpoint for an unknown bucket", async function () {
            const { provider } = await loadFixture(providerFixture);
            const endpoint = { ...ENDPOINT, bucket: bucketTag(MONTHLY) };

            await expect(provider.openProvider(NAME, [DAILY], [endpoint]))
                .to.be.revertedWithCustomError(provider, "BucketDoesNotExist");
        });

        it("Should revert on a duplicate endpoint", async function () {
            const { provider } = await loadFixture(providerFixture);

            await expect(provider.openProvider(NAME, [DAILY], [ENDPOINT, ENDPOINT]))
                .to.be.revertedWithCustomError(provider, "EndpointAlreadyExists");
        });
    });

    describe("closeProvider", function () {
        it("Should remove the provider", async function () {
            const { provider, owner, id } = await loadFixture(openedFixture);

            await provider.connect(owner).closeProvider(id);

            await expect(provider.getProvider(id)).to.be.revertedWithCustomError(provider, "ProviderDoesNotExist");
        });

        it("Should revert when not called by the owner", async function () {
            const { provider, other, id } = await loadFixture(openedFixture);

            await expect(provider.connect(other).closeProvider(id))
                .to.be.revertedWithCustomError(provider, "ProviderUnauthorizedAccount")
                .withArgs(other.address);
        });
    });

    describe("transferProvider", function () {
        it("Should change the owner", async function () {
            const { provider, owner, other, id } = await loadFixture(openedFixture);

            await provider.connect(owner).transferProvider(id, other);

            expect((await provider.getProvider(id)).owner).to.eq(other.address);
        });

        it("Should revert on the zero address or the current owner", async function () {
            const { provider, owner, id } = await loadFixture(openedFixture);

            await expect(provider.connect(owner).transferProvider(id, ethers.ZeroAddress))
                .to.be.revertedWithCustomError(provider, "ProviderInvalidAccount");
            await expect(provider.connect(owner).transferProvider(id, owner))
                .to.be.revertedWithCustomError(provider, "ProviderInvalidAccount");
        });

        it("Should revert when not called by the owner", async function () {
            const { provider, other, id } = await loadFixture(openedFixture);

            await expect(provider.connect(other).transferProvider(id, other))
                .to.be.revertedWithCustomError(provider, "ProviderUnauthorizedAccount");
        });
    });

    describe("Buckets", function () {
        it("Should create and remove a bucket", async function () {
            const { provider, owner, id } = await loadFixture(openedFixture);

            await provider.connect(owner).createBucket(id, MONTHLY);
            expect(await provider.getProviderBuckets(id)).to.deep.eq([bucketTag(DAILY), bucketTag(MONTHLY)]);

            await provider.connect(owner).removeBucket(id, bucketTag(MONTHLY));
            expect(await provider.getProviderBuckets(id)).to.deep.eq([bucketTag(DAILY)]);
        });

        it("Should revert on a duplicate or unknown bucket", async function () {
            const { provider, owner, id } = await loadFixture(openedFixture);

            await expect(provider.connect(owner).createBucket(id, DAILY))
                .to.be.revertedWithCustomError(provider, "BucketAlreadyExists");
            await expect(provider.connect(owner).removeBucket(id, bucketTag(MONTHLY)))
                .to.be.revertedWithCustomError(provider, "BucketDoesNotExist");
        });

        it("Should revert when not called by the owner", async function () {
            const { provider, other, id } = await loadFixture(openedFixture);

            await expect(provider.connect(other).createBucket(id, MONTHLY))
                .to.be.revertedWithCustomError(provider, "ProviderUnauthorizedAccount");
            await expect(provider.connect(other).removeBucket(id, bucketTag(DAILY)))
                .to.be.revertedWithCustomError(provider, "ProviderUnauthorizedAccount");
            await expect(provider.connect(other).renameBucket(id, bucketTag(DAILY), "renamed"))
                .to.be.revertedWithCustomError(provider, "ProviderUnauthorizedAccount");
        });
    });

    describe("Endpoints", function () {
        const other: Endpoint = { amount: ETH_1, token: "0x0000000000000000000000000000000000000002", bucket: bucketTag(DAILY) };

        it("Should create and remove an endpoint", async function () {
            const { provider, owner, id } = await loadFixture(openedFixture);

            await provider.connect(owner).createEndpoint(id, other);
            expect(await provider.getProviderEndpoints(id)).to.deep.eq([endpointTag(ENDPOINT), endpointTag(other)]);

            await provider.connect(owner).removeEndpoint(id, endpointTag(other));
            expect(await provider.getProviderEndpoints(id)).to.deep.eq([endpointTag(ENDPOINT)]);
        });

        it("Should revert on a duplicate or unknown endpoint", async function () {
            const { provider, owner, id } = await loadFixture(openedFixture);

            await expect(provider.connect(owner).createEndpoint(id, ENDPOINT))
                .to.be.revertedWithCustomError(provider, "EndpointAlreadyExists");
            await expect(provider.connect(owner).removeEndpoint(id, endpointTag(other)))
                .to.be.revertedWithCustomError(provider, "EndpointDoesNotExist");
        });

        it("Should modify the endpoint amount", async function () {
            const { provider, owner, id } = await loadFixture(openedFixture);

            await provider.connect(owner).modifyEndpoint(id, endpointTag(ENDPOINT), ETH_1 * 2n);

            expect((await provider.getTransaction(id, endpointTag(ENDPOINT))).value).to.eq(ETH_1 * 2n);
        });

        it("Should return the transaction for an endpoint", async function () {
            const { provider, owner, id } = await loadFixture(openedFixture);

            expect(await provider.getTransaction(id, endpointTag(ENDPOINT)))
                .to.deep.eq([ETH_1, TOKEN, owner.address, BigInt(Interval.Daily)]);
        });
    });
});
