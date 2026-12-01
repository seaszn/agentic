// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FluentHostable} from "./FluentHostable.sol";
import {IFluentHost, Settings} from "./interfaces/IFluentHost.sol";
import {Interval, IntervalUtils} from "./libraries/Interval.sol";

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {ERC20Upgradeable} from "@openzeppelin/contracts-upgradeable/token/ERC20/ERC20Upgradeable.sol";

// A token wrapped one-to-one, the way WETH wraps ETH, that also runs the subscriptions paid in it
contract FluentToken is ERC20Upgradeable, FluentHostable, UUPSUpgradeable, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;
    using IntervalUtils for Interval;

    // One tier of a provider, for one interval, at one price in this token.
    // A plan is never stored: its id is the hash of these terms, so they cannot change.
    struct Plan {
        bytes32 provider;
        uint256 price;
        Interval interval;
        bytes32 tier;
    }

    // One slot
    struct Subscription {
        bytes20 plan;
        uint64 paidUntil;
        bool cancelled;
        bool downgrading;
    }

    // One slot: what a sentinel earned, and the protocol's share of the fees it collected
    struct Earned {
        uint128 reward;
        uint128 fee;
    }

    // What renewing a plan takes, worked out once per call
    struct Renewal {
        bytes20 plan;
        uint256 price;
        uint256 fee;
        uint256 maxReward;
        uint256 length;
        uint256 grace;
        uint256 retry;
    }

    enum Outcome {
        Renewed,
        NotSubscribed,
        Cancelled,
        NotDue,
        Lapsed,
        Unfunded
    }

    uint256 private constant SCALE = 100_000;
    address private constant ETH = address(0);

    event Deposit(address indexed account, uint256 amount);
    event Withdrawal(address indexed account, uint256 amount);

    event Claimed(address indexed sentinel, uint256 amount);
    event Collected(uint256 amount);
    event EarningsWithdrawn(bytes32 indexed provider, address to, uint256 amount);

    event PlanPublished(bytes20 indexed plan, bytes32 indexed provider, uint256 price, Interval interval, bytes32 tier);
    event PlanRetired(bytes20 indexed plan);

    event Subscribed(bytes20 indexed plan, address indexed account, uint64 paidUntil);
    event Renewed(bytes20 indexed plan, address indexed account, uint64 paidUntil);
    event Switched(bytes20 indexed plan, address indexed account);
    event Downgrading(bytes20 indexed plan, address indexed account);
    event Cancelled(bytes32 indexed provider, address indexed account);

    error Paused();
    error Unauthorized(address account);
    error AccountInvalid();
    error ValueInvalid();
    error BalanceInsufficient();
    error TokenClosed();

    error PlanPriceInvalid();
    error PlanAlreadyPublished();
    error PlanNotPublished();
    error PlanMismatch();

    error SubscriptionActive();
    error SubscriptionNotActive();
    error SubscriptionDoesNotExist();
    error NotRenewed(Outcome outcome);

    // A copy of the host's settings, which the factory passes on
    Settings private _settings;

    // Created this token, and is the only one that configures or upgrades it
    address public factory;

    // The zero address for ETH
    address public underlying;
    uint8 private _decimals;

    // The smallest price a plan may have, zero while the token is closed
    uint256 public minPrice;
    // plan id => open to new subscribers
    mapping(bytes20 => bool) public published;

    // What the token holds in its own balance belongs to these three
    mapping(bytes32 => uint256) private _earnings;
    mapping(address => Earned) private _earned;
    uint256 private _fees;

    // provider => account
    mapping(bytes32 => mapping(address => Subscription)) private _subscriptions;
    // provider => account => plan the next renewal moves to
    mapping(bytes32 => mapping(address => bytes20)) private _downgrades;

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(
        IFluentHost host_,
        address underlying_,
        string calldata name_,
        string calldata symbol_,
        uint8 decimals_,
        uint256 minPrice_,
        Settings calldata settings_
    ) external initializer {
        factory = _msgSender();
        underlying = underlying_;
        minPrice = minPrice_;

        _decimals = decimals_;
        _settings = settings_;

        __ERC20_init(name_, symbol_);
        // The host knows the providers' owners and the treasury
        __FluentRoutable_init(host_);
    }

    /** Wrapper Methods */
    // Wraps ETH, as WETH does. Sending ETH to the token does the same
    function deposit() external payable {
        _depositETH();
    }

    receive() external payable {
        _depositETH();
    }

    // Wraps the underlying token
    function deposit(uint256 amount) external nonReentrant {
        address account = _msgSender();
        address underlying_ = underlying;

        if (underlying_ == ETH) {
            revert ValueInvalid();
        }

        _open();

        // Mint what arrived, which is less than what was sent when the underlying token takes a fee
        uint256 held = IERC20(underlying_).balanceOf(address(this));
        IERC20(underlying_).safeTransferFrom(account, address(this), amount);
        amount = IERC20(underlying_).balanceOf(address(this)) - held;

        _mint(account, amount);

        emit Deposit(account, amount);
    }

    // Unwraps. Never paused
    function withdraw(uint256 amount) external nonReentrant {
        address account = _msgSender();
        address underlying_ = underlying;

        _burn(account, amount);

        if (underlying_ == ETH) {
            Address.sendValue(payable(account), amount);
        } else {
            IERC20(underlying_).safeTransfer(account, amount);
        }

        emit Withdrawal(account, amount);
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    // Tokens sent to the token itself would be stuck next to what it holds for others
    function transfer(address to, uint256 value) public override returns (bool) {
        _notSelf(to);

        return super.transfer(to, value);
    }

    function transferFrom(address from, address to, uint256 value) public override returns (bool) {
        _notSelf(to);

        return super.transferFrom(from, to, value);
    }

    /** Payout Methods */
    // Never paused
    function withdrawEarnings(bytes32 provider, uint256 amount, address to) external onlyOwner(provider) {
        uint256 earnings = _earnings[provider];

        if (earnings < amount) {
            revert BalanceInsufficient();
        }

        _notSelf(to);

        _earnings[provider] = earnings - amount;
        _transfer(address(this), to, amount);

        emit EarningsWithdrawn(provider, to, amount);
    }

    // Pays a sentinel its rewards
    function claim() external {
        address sentinel = _msgSender();
        Earned storage earned = _earned[sentinel];
        uint256 reward = earned.reward;

        earned.reward = 0;
        _transfer(address(this), sentinel, reward);

        emit Claimed(sentinel, reward);
    }

    // Sends the protocol's fees to the treasury. Anyone may call it
    function collect(address[] calldata sentinels) external {
        uint256 collected = _fees;
        _fees = 0;

        for (uint256 i; i < sentinels.length; ++i) {
            Earned storage earned = _earned[sentinels[i]];

            collected += earned.fee;
            earned.fee = 0;
        }

        _transfer(address(this), host.treasury(), collected);

        emit Collected(collected);
    }

    /** Plan Methods */
    function publish(Plan calldata plan) external onlyOwner(plan.provider) returns (bytes20) {
        _open();

        if (plan.price < minPrice) {
            revert PlanPriceInvalid();
        }

        bytes20 id = _id(plan);

        if (published[id]) {
            revert PlanAlreadyPublished();
        }

        published[id] = true;

        emit PlanPublished(id, plan.provider, plan.price, plan.interval, plan.tier);

        return id;
    }

    // Closes a plan to new subscribers. Those it has keep renewing at the price they agreed to
    function retire(Plan calldata plan) external onlyOwner(plan.provider) {
        bytes20 id = _id(plan);

        if (!published[id]) {
            revert PlanNotPublished();
        }

        delete published[id];

        emit PlanRetired(id);
    }

    /** Subscription Methods */
    function subscribe(Plan calldata plan) external {
        Settings memory settings = _live();
        address account = _msgSender();
        bytes20 id = _id(plan);

        if (!published[id]) {
            revert PlanNotPublished();
        }

        if (block.timestamp < _subscriptions[plan.provider][account].paidUntil) {
            revert SubscriptionActive();
        }

        _pay(plan.provider, account, plan.price, settings.fee);

        uint64 paidUntil = uint64(block.timestamp + plan.interval.length());
        _subscriptions[plan.provider][account] = Subscription(id, paidUntil, false, false);

        emit Subscribed(id, account, paidUntil);
    }

    // Moving to the plan the subscription is already on drops a recorded downgrade
    function switchPlan(Plan calldata from, Plan calldata to) external {
        Settings memory settings = _live();
        address account = _msgSender();
        bytes20 id = _id(to);

        if (from.provider != to.provider || from.interval != to.interval) {
            revert PlanMismatch();
        }

        if (!published[id]) {
            revert PlanNotPublished();
        }

        Subscription storage sub = _subscriptions[from.provider][account];
        uint256 until = sub.paidUntil;

        if (sub.plan != _id(from) || sub.cancelled || block.timestamp >= until) {
            revert SubscriptionNotActive();
        }

        // A downgrade waits for the next renewal, which then charges the lower price
        if (to.price < from.price) {
            _downgrades[from.provider][account] = id;
            sub.downgrading = true;

            emit Downgrading(id, account);

            return;
        }

        // An upgrade applies at once and pays the difference for the time left
        uint256 difference = ((to.price - from.price) * (until - block.timestamp)) / to.interval.length();
        _pay(to.provider, account, difference, settings.fee);

        sub.plan = id;
        sub.downgrading = false;

        emit Switched(id, account);
    }

    // Never paused. The paid period runs out, and nothing is refunded
    function cancel(bytes32 provider) external {
        address account = _msgSender();
        Subscription storage sub = _subscriptions[provider][account];

        if (sub.paidUntil == 0 || sub.cancelled) {
            revert SubscriptionDoesNotExist();
        }

        sub.cancelled = true;

        emit Cancelled(provider, account);
    }

    function renew(Plan calldata plan, address account) external {
        Renewal memory renewal = _renewal(plan, _live());

        (Outcome outcome, uint256 reward) = _renew(_subscriptions[plan.provider], renewal, plan.provider, account);

        if (outcome != Outcome.Renewed) {
            revert NotRenewed(outcome);
        }

        _settle(plan, renewal.fee, 1, reward);
    }

    // Skips every account that cannot be renewed, so one of them never holds up the rest
    function renewMany(Plan calldata plan, address[] calldata accounts) external {
        Renewal memory renewal = _renewal(plan, _live());
        mapping(address => Subscription) storage subscriptions = _subscriptions[plan.provider];

        uint256 count;
        uint256 rewards;

        for (uint256 i; i < accounts.length; ++i) {
            (Outcome outcome, uint256 reward) = _renew(subscriptions, renewal, plan.provider, accounts[i]);

            if (outcome == Outcome.Renewed) {
                rewards += reward;
                ++count;
            }
        }

        _settle(plan, renewal.fee, count, rewards);
    }

    /** Factory Methods */
    function configure(Settings calldata settings_) external onlyFactory {
        _settings = settings_;
    }

    function setMinPrice(uint256 minPrice_) external onlyFactory {
        minPrice = minPrice_;
    }

    /** View Methods */
    function earningsOf(bytes32 provider) external view returns (uint256) {
        return _earnings[provider];
    }

    function earnedBy(address sentinel) external view returns (Earned memory) {
        return _earned[sentinel];
    }

    // The protocol's fees on first payments and upgrades. Those on renewals wait with the sentinel that collected them
    function fees() external view returns (uint256) {
        return _fees;
    }

    function getSettings() external view returns (Settings memory) {
        return _settings;
    }

    // An account has access to a provider while block.timestamp < paidUntil
    function getSubscription(bytes32 provider, address account) external view returns (Subscription memory) {
        return _subscriptions[provider][account];
    }

    // The plan the next renewal moves to, while the subscription is downgrading
    function getDowngrade(bytes32 provider, address account) external view returns (bytes20) {
        return _downgrades[provider][account];
    }

    function planId(Plan calldata plan) external view returns (bytes20) {
        return _id(plan);
    }

    /** Utility Methods */
    function _live() private view returns (Settings memory settings) {
        settings = _settings;

        if (settings.paused) {
            revert Paused();
        }
    }

    function _open() private view {
        _live();

        if (minPrice == 0) {
            revert TokenClosed();
        }
    }

    function _notSelf(address to) private view {
        if (to == address(this)) {
            revert AccountInvalid();
        }
    }

    function _depositETH() private {
        address account = _msgSender();

        if (underlying != ETH) {
            revert ValueInvalid();
        }

        _open();
        _mint(account, msg.value);

        emit Deposit(account, msg.value);
    }

    // The id keeps 160 bits of the hash: a provider picks its own terms, so it could search for a collision in less.
    // The token's address is part of it, so no two tokens share a plan
    function _id(Plan calldata plan) private view returns (bytes20) {
        return bytes20(keccak256(abi.encode(address(this), plan)));
    }

    function _renewal(Plan calldata plan, Settings memory settings) private view returns (Renewal memory renewal) {
        renewal.plan = _id(plan);
        renewal.price = plan.price;
        renewal.fee = (plan.price * settings.fee) / SCALE;
        renewal.maxReward = (plan.price * settings.maxReward) / SCALE;
        renewal.length = plan.interval.length();
        renewal.grace = (renewal.length * settings.grace) / SCALE;
        renewal.retry = (renewal.length * settings.retry) / SCALE;
    }

    function _renew(
        mapping(address => Subscription) storage subscriptions,
        Renewal memory renewal,
        bytes32 provider,
        address account
    ) private returns (Outcome, uint256 reward) {
        Subscription storage sub = subscriptions[account];
        bool downgrading = sub.downgrading;

        // A recorded downgrade renews on the terms of the plan it moves to, and on no other
        if (downgrading ? _downgrades[provider][account] != renewal.plan : sub.plan != renewal.plan) {
            return (Outcome.NotSubscribed, 0);
        }

        if (sub.cancelled) {
            return (Outcome.Cancelled, 0);
        }

        uint256 until = sub.paidUntil;
        uint256 elapsed;
        uint64 paidUntil;

        // Times are seconds that fit in 64 bits, so these sums cannot overflow
        unchecked {
            if (block.timestamp + renewal.grace < until) {
                return (Outcome.NotDue, 0);
            }

            if (block.timestamp > until + renewal.retry) {
                return (Outcome.Lapsed, 0);
            }

            elapsed = block.timestamp + renewal.grace - until;
            // One period further, however early or late the renewal is sent
            paidUntil = uint64(until + renewal.length);
        }

        if (balanceOf(account) < renewal.price) {
            return (Outcome.Unfunded, 0);
        }

        sub.paidUntil = paidUntil;

        if (downgrading) {
            sub.plan = renewal.plan;
            sub.downgrading = false;
        }

        // The price waits in the token's own balance until the provider, the sentinel and the protocol take their parts
        _update(account, address(this), renewal.price);

        // The reward climbs from zero when the window opens to its maximum when the period ends
        reward = elapsed < renewal.grace ? (renewal.maxReward * elapsed) / renewal.grace : renewal.maxReward;

        emit Renewed(renewal.plan, account, paidUntil);

        return (Outcome.Renewed, reward);
    }

    // The provider gets the price minus the fee, the sentinel its rewards, and the protocol the rest of the fee
    function _settle(Plan calldata plan, uint256 fee, uint256 count, uint256 rewards) private {
        if (count == 0) {
            return;
        }

        uint256 collected = fee * count;
        Earned storage earned = _earned[_msgSender()];

        _earnings[plan.provider] += plan.price * count - collected;

        uint128 reward = earned.reward + SafeCast.toUint128(rewards);
        uint128 held = earned.fee + SafeCast.toUint128(collected - rewards);

        earned.reward = reward;
        earned.fee = held;
    }

    // A first payment or an upgrade: no sentinel is involved, so the protocol keeps the whole fee
    function _pay(bytes32 provider, address account, uint256 amount, uint256 rate) private {
        if (balanceOf(account) < amount) {
            revert BalanceInsufficient();
        }

        uint256 fee = (amount * rate) / SCALE;

        _update(account, address(this), amount);
        _earnings[provider] += amount - fee;
        _fees += fee;
    }

    // Only the factory upgrades a token, and it moves all of them together
    function _authorizeUpgrade(address newImplementation) internal override onlyFactory {}

    modifier onlyFactory() {
        if (_msgSender() != factory) {
            revert Unauthorized(_msgSender());
        }

        _;
    }

    modifier onlyOwner(bytes32 provider) {
        if (host.ownerOf(provider) != _msgSender()) {
            revert Unauthorized(_msgSender());
        }

        _;
    }
}
