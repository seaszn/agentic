// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

// One slot. Rates and shares are parts of 100_000
struct Settings {
    bool paused;
    uint32 fee;
    uint32 maxReward;
    uint32 grace;
    uint32 retry;
}

// What the factory and the tokens ask their host
interface IFluentHost {
    function governance() external view returns (address);

    function treasury() external view returns (address);

    function ownerOf(bytes32 provider) external view returns (address);

    function getSettings() external view returns (Settings memory);
}
