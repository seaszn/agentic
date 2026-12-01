// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Settings} from "./IFluentHost.sol";

interface IFluentTokenFactory {
    function createToken(address underlying, uint256 minPrice) external returns (address);

    function configure(Settings calldata settings) external;

    function implementation() external view returns (address);

    function tokenOf(address underlying) external view returns (address);

    function whitelisted(address token) external view returns (bool);

    function getTokens() external view returns (address[] memory);
}
