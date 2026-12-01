// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FluentToken} from "./FluentToken.sol";
import {FluentHostable} from "./FluentHostable.sol";
import {IFluentHost, Settings} from "./interfaces/IFluentHost.sol";
import {IFluentTokenFactory} from "./interfaces/IFluentTokenFactory.sol";

import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";

// Creates the wrapped token of each underlying token, and keeps all of them on the host's settings and on one version of the code
contract FluentTokenFactory is IFluentTokenFactory, FluentHostable, UUPSUpgradeable {
    address private constant ETH = address(0);

    event TokenCreated(address indexed underlying, address indexed token);
    event MinPriceChanged(address indexed token, uint256 minPrice);
    event ImplementationChanged(address implementation);

    error Unauthorized(address account);
    error AccountInvalid();

    error TokenAlreadyExists();
    error TokenDoesNotExist();

    // The code every token runs
    address public implementation;

    // underlying => its token. The zero address stands for ETH
    mapping(address => address) public tokenOf;
    // token => created here
    mapping(address => bool) public whitelisted;

    address[] private _tokens;

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(IFluentHost host_, address implementation_) external initializer {
        if (address(host_) == address(0) || implementation_ == address(0)) {
            revert AccountInvalid();
        }

        implementation = implementation_;

        __FluentRoutable_init(host_);
    }

    // Deploys the wrapped token of an underlying token, or of ETH
    function createToken(address underlying, uint256 minPrice) external onlyGovernance returns (address token) {
        if (tokenOf[underlying] != address(0)) {
            revert TokenAlreadyExists();
        }

        string memory name = "Ether";
        string memory symbol = "ETH";
        uint8 decimals = 18;

        if (underlying != ETH) {
            name = IERC20Metadata(underlying).name();
            symbol = IERC20Metadata(underlying).symbol();
            decimals = IERC20Metadata(underlying).decimals();
        }

        token = address(
            new ERC1967Proxy(
                implementation,
                abi.encodeCall(
                    FluentToken.initialize,
                    (
                        host,
                        underlying,
                        string.concat("Fluent ", name),
                        string.concat(symbol, ".fl"),
                        decimals,
                        minPrice,
                        host.getSettings()
                    )
                )
            )
        );

        tokenOf[underlying] = token;
        whitelisted[token] = true;
        _tokens.push(token);

        emit TokenCreated(underlying, token);
    }

    // A minimum price of zero closes the token to deposits and new plans
    function setMinPrice(address token, uint256 minPrice) external onlyGovernance {
        if (!whitelisted[token]) {
            revert TokenDoesNotExist();
        }

        FluentToken(payable(token)).setMinPrice(minPrice);

        emit MinPriceChanged(token, minPrice);
    }

    // Moves every token to new code, and deploys the tokens that follow with it
    function upgradeTokens(address implementation_) external onlyGovernance {
        implementation = implementation_;

        for (uint256 i; i < _tokens.length; ++i) {
            FluentToken(payable(_tokens[i])).upgradeToAndCall(implementation_, "");
        }

        emit ImplementationChanged(implementation_);
    }

    // The host calls this whenever its settings change. Every token keeps a copy,
    // so that a renewal reads them without leaving the token
    function configure(Settings calldata settings) external onlyRouter {
        for (uint256 i; i < _tokens.length; ++i) {
            FluentToken(payable(_tokens[i])).configure(settings);
        }
    }

    function getTokens() external view returns (address[] memory) {
        return _tokens;
    }

    function _authorizeUpgrade(address newImplementation) internal override onlyGovernance {}

    modifier onlyGovernance() {
        if (_msgSender() != host.governance()) {
            revert Unauthorized(_msgSender());
        }

        _;
    }
}
