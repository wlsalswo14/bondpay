// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {OracleGuard} from "./OracleGuard.sol";

/// @title BondVault — "x402 lets agents pay. BondPay makes them pay back."
/// @notice Seller agents post a native-HSK bond. Buyers pay upfront through HSP (x402 / AP2 mandates).
///         Every order locks part of the bond. If the seller's own signed delivery contradicts the
///         on-chain APRO oracle, or the seller never delivers before its signed deadline,
///         anyone can settle and the locked bond is paid to the buyer. No trusted verifier moves money.
contract BondVault is EIP712, ReentrancyGuard {
    // ---------------------------------------------------------------- types

    struct Quote {
        bytes32 orderId;
        uint256 agentId;
        address buyer;
        bytes32 asset;
        uint256 amountUsdCents;
        uint64 deadline;
    }

    struct Delivery {
        bytes32 orderId;
        bytes32 payloadHash;
        uint256 reportedPrice;
        uint64 reportedAt;
    }

    enum OrderState {
        None,
        Bound,
        Delivered,
        Passed,
        Slashed
    }

    enum SlashReason {
        PriceDeviation,
        Timeout
    }

    struct Agent {
        address operator;
        address signer;
        address payTo;
        uint16 maxDeviationBps;
        uint32 slaSeconds;
        uint256 bond;
        uint256 locked;
        uint64 passed;
        uint64 slashed;
        uint64 strikes;
        string metadataURI;
    }

    struct Order {
        uint256 agentId;
        address buyer;
        bytes32 asset;
        uint256 amountUsdCents;
        uint64 deadline;
        uint256 lockedHsk;
        OrderState state;
        bytes32 payloadHash;
        uint256 reportedPrice;
        uint64 reportedAt;
        bytes32 paymentRef;
    }

    struct PendingWithdraw {
        uint256 amount;
        uint64 availableAt;
    }

    // ------------------------------------------------------------ constants

    bytes32 public constant QUOTE_TYPEHASH = keccak256(
        "Quote(bytes32 orderId,uint256 agentId,address buyer,bytes32 asset,uint256 amountUsdCents,uint64 deadline)"
    );
    bytes32 public constant DELIVERY_TYPEHASH =
        keccak256("Delivery(bytes32 orderId,bytes32 payloadHash,uint256 reportedPrice,uint64 reportedAt)");

    /// @notice Compensation locked per order = 120% of the payment, in HSK.
    uint256 public constant COMPENSATION_BPS = 12_000;
    /// @notice Minimum HSK locked per order.
    uint256 public constant MIN_LOCK = 0.01 ether;
    /// @notice Free bond can leave the vault only after this delay (demo value).
    uint64 public constant WITHDRAW_DELAY = 10 minutes;
    /// @notice A delivery's reportedAt must be at most this old when it is submitted.
    uint64 public constant MAX_REPORT_AGE = 10 minutes;
    /// @notice The buyer can dispute (settle against the oracle) only within this window after reportedAt.
    ///         After it, settle always passes. This stops a buyer from waiting for the market to move.
    uint64 public constant SETTLE_WINDOW = 30 minutes;
    uint16 public constant MAX_DEVIATION_CAP = 5_000;

    // -------------------------------------------------------------- storage

    OracleGuard public immutable oracle;
    uint256 public nextAgentId = 1;

    mapping(uint256 agentId => Agent) public agents;
    mapping(bytes32 orderId => Order) public orders;
    mapping(uint256 agentId => PendingWithdraw) public pendingWithdraw;
    mapping(bytes32 orderId => bool) public flagged;

    // --------------------------------------------------------------- errors

    error NotOperator();
    error NotBuyer();
    error UnknownAgent();
    error BadParams();
    error BadSignature();
    error BadState(OrderState state);
    error Expired();
    error NotExpired();
    error InsufficientFreeBond(uint256 free, uint256 needed);
    error StaleReport();
    error WithdrawNotReady();
    error AlreadySet();
    error TransferFailed();

    // --------------------------------------------------------------- events

    event AgentRegistered(
        uint256 indexed agentId,
        address indexed operator,
        address signer,
        address payTo,
        uint16 maxDeviationBps,
        uint32 slaSeconds,
        string metadataURI
    );
    event BondDeposited(uint256 indexed agentId, uint256 amount, uint256 newBond);
    event WithdrawRequested(uint256 indexed agentId, uint256 amount, uint64 availableAt);
    event BondWithdrawn(uint256 indexed agentId, uint256 amount);
    event OrderBound(
        bytes32 indexed orderId,
        uint256 indexed agentId,
        address indexed buyer,
        bytes32 asset,
        uint256 amountUsdCents,
        uint64 deadline,
        uint256 lockedHsk
    );
    event PaymentAttached(bytes32 indexed orderId, bytes32 paymentRef);
    event Delivered(bytes32 indexed orderId, bytes32 payloadHash, uint256 reportedPrice, uint64 reportedAt);
    event Passed(
        bytes32 indexed orderId, uint256 indexed agentId, uint256 oraclePrice, uint256 reportedPrice, uint256 deviationBps
    );
    event Slashed(
        bytes32 indexed orderId,
        uint256 indexed agentId,
        address indexed buyer,
        uint8 reason,
        uint256 compensationHsk,
        uint256 oraclePrice,
        uint256 reportedPrice,
        uint256 deviationBps
    );
    event Strike(bytes32 indexed orderId, uint256 indexed agentId, bytes32 evidenceHash);

    constructor(OracleGuard oracle_) EIP712("BondPay", "1") {
        oracle = oracle_;
    }

    // ---------------------------------------------------------------- agents

    function registerAgent(
        address signer,
        address payTo,
        uint16 maxDeviationBps,
        uint32 slaSeconds,
        string calldata metadataURI
    ) external returns (uint256 agentId) {
        if (signer == address(0) || payTo == address(0) || maxDeviationBps == 0 || maxDeviationBps > MAX_DEVIATION_CAP)
        {
            revert BadParams();
        }
        agentId = nextAgentId++;
        Agent storage a = agents[agentId];
        a.operator = msg.sender;
        a.signer = signer;
        a.payTo = payTo;
        a.maxDeviationBps = maxDeviationBps;
        a.slaSeconds = slaSeconds;
        a.metadataURI = metadataURI;
        emit AgentRegistered(agentId, msg.sender, signer, payTo, maxDeviationBps, slaSeconds, metadataURI);
    }

    function depositBond(uint256 agentId) external payable {
        Agent storage a = _agent(agentId);
        if (msg.value == 0) revert BadParams();
        a.bond += msg.value;
        emit BondDeposited(agentId, msg.value, a.bond);
    }

    function requestWithdraw(uint256 agentId, uint256 amount) external {
        Agent storage a = _agent(agentId);
        if (msg.sender != a.operator) revert NotOperator();
        if (amount == 0 || amount > a.bond) revert BadParams();
        uint64 availableAt = uint64(block.timestamp) + WITHDRAW_DELAY;
        pendingWithdraw[agentId] = PendingWithdraw(amount, availableAt);
        emit WithdrawRequested(agentId, amount, availableAt);
    }

    function executeWithdraw(uint256 agentId) external nonReentrant {
        Agent storage a = _agent(agentId);
        if (msg.sender != a.operator) revert NotOperator();
        PendingWithdraw memory p = pendingWithdraw[agentId];
        if (p.amount == 0 || block.timestamp < p.availableAt) revert WithdrawNotReady();
        uint256 free = a.bond - a.locked;
        if (p.amount > free) revert InsufficientFreeBond(free, p.amount);
        delete pendingWithdraw[agentId];
        a.bond -= p.amount;
        emit BondWithdrawn(agentId, p.amount);
        _send(a.operator, p.amount);
    }

    // ---------------------------------------------------------------- orders

    /// @notice Buyer binds a seller-signed quote. Locks 120% of the payment value (in HSK) from the seller's bond.
    /// @dev Requiring the seller's signature stops anyone from griefing a seller by locking its bond with fake orders.
    function bindOrder(Quote calldata q, bytes calldata sellerSig) external {
        if (msg.sender != q.buyer) revert NotBuyer();
        Agent storage a = _agent(q.agentId);
        Order storage o = orders[q.orderId];
        if (o.state != OrderState.None) revert BadState(o.state);
        if (q.deadline <= block.timestamp) revert Expired();
        if (q.amountUsdCents == 0) revert BadParams();
        if (ECDSA.recover(hashQuote(q), sellerSig) != a.signer) revert BadSignature();

        uint256 lockAmt = quoteCompensationHsk(q.amountUsdCents);
        uint256 free = a.bond - a.locked;
        if (free < lockAmt) revert InsufficientFreeBond(free, lockAmt);
        a.locked += lockAmt;

        o.agentId = q.agentId;
        o.buyer = q.buyer;
        o.asset = q.asset;
        o.amountUsdCents = q.amountUsdCents;
        o.deadline = q.deadline;
        o.lockedHsk = lockAmt;
        o.state = OrderState.Bound;
        emit OrderBound(q.orderId, q.agentId, q.buyer, q.asset, q.amountUsdCents, q.deadline, lockAmt);
    }

    /// @notice Buyer records evidence of the HSP payment (keccak256 of the HSP payment id).
    function attachPayment(bytes32 orderId, bytes32 paymentRef) external {
        Order storage o = orders[orderId];
        if (o.state == OrderState.None) revert BadState(o.state);
        if (msg.sender != o.buyer) revert NotBuyer();
        if (o.paymentRef != bytes32(0) || paymentRef == bytes32(0)) revert AlreadySet();
        o.paymentRef = paymentRef;
        emit PaymentAttached(orderId, paymentRef);
    }

    /// @notice Commits the seller-signed delivery on-chain before the deadline. Anyone may submit it.
    function deliver(Delivery calldata d, bytes calldata sellerSig) external {
        Order storage o = orders[d.orderId];
        if (o.state != OrderState.Bound) revert BadState(o.state);
        if (block.timestamp > o.deadline) revert Expired();
        if (d.reportedAt > block.timestamp || block.timestamp - d.reportedAt > MAX_REPORT_AGE) revert StaleReport();
        if (ECDSA.recover(hashDelivery(d), sellerSig) != agents[o.agentId].signer) revert BadSignature();
        o.payloadHash = d.payloadHash;
        o.reportedPrice = d.reportedPrice;
        o.reportedAt = d.reportedAt;
        o.state = OrderState.Delivered;
        emit Delivered(d.orderId, d.payloadHash, d.reportedPrice, d.reportedAt);
    }

    /// @notice Anyone. Within SETTLE_WINDOW, compares the seller-signed price with APRO:
    ///         within tolerance → Passed (bond unlocked); outside → Slashed (locked HSK paid to buyer).
    ///         After the window the order always passes.
    function settle(bytes32 orderId) external nonReentrant {
        Order storage o = orders[orderId];
        if (o.state != OrderState.Delivered) revert BadState(o.state);
        Agent storage a = agents[o.agentId];

        if (block.timestamp > uint256(o.reportedAt) + SETTLE_WINDOW) {
            _pass(orderId, o, a, 0, 0);
            return;
        }
        (uint256 bps, uint256 oracle8,) = oracle.deviationBps(o.asset, o.reportedPrice);
        if (bps <= a.maxDeviationBps) {
            _pass(orderId, o, a, oracle8, bps);
        } else {
            _slash(orderId, o, a, SlashReason.PriceDeviation, oracle8, bps);
        }
    }

    /// @notice Anyone. Seller signed a deadline and never delivered → locked HSK is paid to the buyer.
    function claimTimeout(bytes32 orderId) external nonReentrant {
        Order storage o = orders[orderId];
        if (o.state != OrderState.Bound) revert BadState(o.state);
        if (block.timestamp <= o.deadline) revert NotExpired();
        _slash(orderId, o, agents[o.agentId], SlashReason.Timeout, 0, 0);
    }

    /// @notice Buyer's deterministic firewall blocked the payload (e.g. prompt injection).
    ///         Recorded as a reputation strike only: subjective judgments never move bond money.
    function flagInjection(bytes32 orderId, bytes32 evidenceHash) external {
        Order storage o = orders[orderId];
        if (o.state == OrderState.None) revert BadState(o.state);
        if (msg.sender != o.buyer) revert NotBuyer();
        if (flagged[orderId]) revert AlreadySet();
        flagged[orderId] = true;
        agents[o.agentId].strikes++;
        emit Strike(orderId, o.agentId, evidenceHash);
    }

    // ----------------------------------------------------------------- views

    function freeBond(uint256 agentId) external view returns (uint256) {
        Agent storage a = agents[agentId];
        return a.bond - a.locked;
    }

    function quoteCompensationHsk(uint256 amountUsdCents) public view returns (uint256 hskWei) {
        hskWei = oracle.usdCentsToHsk((amountUsdCents * COMPENSATION_BPS) / 10_000);
        if (hskWei < MIN_LOCK) hskWei = MIN_LOCK;
    }

    function hashQuote(Quote calldata q) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(QUOTE_TYPEHASH, q.orderId, q.agentId, q.buyer, q.asset, q.amountUsdCents, q.deadline))
        );
    }

    function hashDelivery(Delivery calldata d) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(DELIVERY_TYPEHASH, d.orderId, d.payloadHash, d.reportedPrice, d.reportedAt))
        );
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // -------------------------------------------------------------- internal

    function _agent(uint256 agentId) internal view returns (Agent storage a) {
        a = agents[agentId];
        if (a.operator == address(0)) revert UnknownAgent();
    }

    function _pass(bytes32 orderId, Order storage o, Agent storage a, uint256 oracle8, uint256 bps) internal {
        o.state = OrderState.Passed;
        a.locked -= o.lockedHsk;
        a.passed++;
        emit Passed(orderId, o.agentId, oracle8, o.reportedPrice, bps);
    }

    function _slash(
        bytes32 orderId,
        Order storage o,
        Agent storage a,
        SlashReason reason,
        uint256 oracle8,
        uint256 bps
    ) internal {
        uint256 amt = o.lockedHsk;
        o.state = OrderState.Slashed;
        a.locked -= amt;
        a.bond -= amt;
        a.slashed++;
        emit Slashed(orderId, o.agentId, o.buyer, uint8(reason), amt, oracle8, o.reportedPrice, bps);
        _send(o.buyer, amt);
    }

    function _send(address to, uint256 amt) internal {
        (bool ok,) = to.call{value: amt}("");
        if (!ok) revert TransferFailed();
    }
}
