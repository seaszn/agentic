// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.4;

struct Provider {
    bytes32 id;
    string name;
    address owner;
}

library ProviderUtils {
    function id(
        string calldata name,
        address account
    ) internal pure returns (bytes32) {
        return keccak256(abi.encode(account, name));
    }

    function open(
        Provider storage self,
        address owner,
        string calldata name
    ) internal {
        self.id = id(name, owner);
        self.name = name;
        self.owner = owner;
    }

    function exists(Provider storage self) internal view returns (bool) {
        return self.owner != address(0);
    }
}
