// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IFluentHost, Settings} from "./interfaces/IFluentHost.sol";
import {IFluentTokenFactory} from "./interfaces/IFluentTokenFactory.sol";
import {Provider, ProviderUtils} from "./libraries/Provider.sol";

import {ContextUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/ContextUpgradeable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";

// The host: who governs, the settings every token follows, and the providers
contract Fluent is IFluentHost, UUPSUpgradeable, ContextUpgradeable {
    using ProviderUtils for Provider;

    uint256 private constant SCALE = 100_000;
    uint256 private constant MAX_FEE = 10_000; // 10%

    event ProviderOpened(bytes32 indexed provider, address indexed owner, string name);
    event ProviderTransferred(bytes32 indexed provider, address indexed owner);

    event SettingsChanged(uint32 fee, uint32 maxReward, uint32 grace, uint32 retry);
    event PauseChanged(bool paused);
    event FactoryChanged(address factory);
    event GovernanceChanged(address governance);
    event GuardianChanged(address guardian);
    event TreasuryChanged(address treasury);

    error Unauthorized(address account);
    error AccountInvalid();
    error SettingsInvalid();
    error FactoryAlreadySet();

    error ProviderNameInvalid();
    error ProviderAlreadyExists();
    error ProviderDoesNotExist();

    Settings private _settings;

    address public governance;
    address public guardian;
    address public treasury;

    // Creates the tokens and passes the settings on to them
    IFluentTokenFactory public factory;

    mapping(bytes32 => Provider) private _providers;

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(
        address governance_,
        address guardian_,
        address treasury_,
        uint32 fee_,
        uint32 maxReward_,
        uint32 grace_,
        uint32 retry_
    ) external initializer {
        if (governance_ == address(0) || treasury_ == address(0)) {
            revert AccountInvalid();
        }

        governance = governance_;
        guardian = guardian_;
        treasury = treasury_;

        _setSettings(fee_, maxReward_, grace_, retry_);

        __Context_init();
    }

    /** Provider Methods */
    function openProvider(string calldata name) external returns (bytes32) {
        address account = _msgSender();

        // Ensure the name is always between 1 and 32 characters long
        if (bytes(name).length > 32 || bytes(name).length == 0) {
            revert ProviderNameInvalid();
        }

        bytes32 provider = ProviderUtils.id(name, account);
        Provider storage provider_ = _providers[provider];

        if (provider_.exists()) {
            revert ProviderAlreadyExists();
        }

        provider_.open(account, name);

        emit ProviderOpened(provider, account, name);

        return provider;
    }

    function transferProvider(bytes32 provider, address account) external {
        Provider storage provider_ = _getProvider(provider);

        if (provider_.owner != _msgSender()) {
            revert Unauthorized(_msgSender());
        }

        if (account == address(0)) {
            revert AccountInvalid();
        }

        provider_.owner = account;

        emit ProviderTransferred(provider, account);
    }

    /** Governance Methods */
    function setSettings(uint32 fee_, uint32 maxReward_, uint32 grace_, uint32 retry_) external onlyGovernance {
        _setSettings(fee_, maxReward_, grace_, retry_);
        _configure();
    }

    // Set once. The factory itself can be upgraded, so the tokens it created never lose their link to the settings
    function setFactory(IFluentTokenFactory factory_) external onlyGovernance {
        if (address(factory) != address(0)) {
            revert FactoryAlreadySet();
        }

        if (address(factory_) == address(0)) {
            revert AccountInvalid();
        }

        factory = factory_;

        emit FactoryChanged(address(factory_));
    }

    function setGovernance(address governance_) external onlyGovernance {
        if (governance_ == address(0)) {
            revert AccountInvalid();
        }

        governance = governance_;

        emit GovernanceChanged(governance_);
    }

    function setGuardian(address guardian_) external onlyGovernance {
        guardian = guardian_;

        emit GuardianChanged(guardian_);
    }

    function setTreasury(address treasury_) external onlyGovernance {
        if (treasury_ == address(0)) {
            revert AccountInvalid();
        }

        treasury = treasury_;

        emit TreasuryChanged(treasury_);
    }

    // Stops deposits, subscribing, switching and renewals in every token. Withdrawing and cancelling keep working
    function pause() external {
        address account = _msgSender();

        if (account != guardian && account != governance) {
            revert Unauthorized(account);
        }

        _settings.paused = true;
        _configure();

        emit PauseChanged(true);
    }

    function unpause() external onlyGovernance {
        _settings.paused = false;
        _configure();

        emit PauseChanged(false);
    }

    /** View Methods */
    function getSettings() external view returns (Settings memory) {
        return _settings;
    }

    function getProvider(bytes32 provider) external view returns (string memory name, address owner) {
        Provider storage provider_ = _getProvider(provider);

        name = provider_.name;
        owner = provider_.owner;
    }

    // The zero address for a provider that does not exist
    function ownerOf(bytes32 provider) external view returns (address) {
        return _providers[provider].owner;
    }

    /** Utility Methods */
    function _setSettings(uint32 fee_, uint32 maxReward_, uint32 grace_, uint32 retry_) private {
        // The reward is paid out of the fee. Each window stays under half the period, so that a renewal
        // collected late never meets the next one, also when the settings change in between
        if (fee_ > MAX_FEE || maxReward_ > fee_ || grace_ >= SCALE / 2 || retry_ >= SCALE / 2) {
            revert SettingsInvalid();
        }

        Settings storage settings = _settings;

        settings.fee = fee_;
        settings.maxReward = maxReward_;
        settings.grace = grace_;
        settings.retry = retry_;

        emit SettingsChanged(fee_, maxReward_, grace_, retry_);
    }

    // Before a factory is set there are no tokens to tell
    function _configure() private {
        if (address(factory) != address(0)) {
            factory.configure(_settings);
        }
    }

    function _getProvider(bytes32 provider) private view returns (Provider storage) {
        Provider storage provider_ = _providers[provider];

        if (!provider_.exists()) {
            revert ProviderDoesNotExist();
        }

        return provider_;
    }

    function _authorizeUpgrade(address newImplementation) internal override onlyGovernance {}

    modifier onlyGovernance() {
        if (_msgSender() != governance) {
            revert Unauthorized(_msgSender());
        }

        _;
    }
}
