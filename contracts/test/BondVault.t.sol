// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {BondVault} from "../src/BondVault.sol";
import {OracleGuard} from "../src/OracleGuard.sol";
import {MockAggregator} from "../src/MockAggregator.sol";

contract BondVaultTest is Test {
    BondVault vault;
    OracleGuard guard;
    MockAggregator btc;
    MockAggregator hsk;

    uint256 sellerPk = 0xA11CE;
    address seller;
    address operator = makeAddr("operator");
    address payTo = makeAddr("payTo");
    address buyer = makeAddr("buyer");
    address stranger = makeAddr("stranger");

    bytes32 constant BTC = keccak256("BTC/USD");
    int256 constant BTC_PRICE = 59_263_98000000; // $59,263.98, 8 decimals
    int256 constant HSK_PRICE = 7_992_800; // $0.079928
    uint256 agentId;

    function setUp() public {
        vm.warp(1_800_000_000);
        seller = vm.addr(sellerPk);
        guard = new OracleGuard(address(this));
        btc = new MockAggregator(address(this), "BTC/USD", BTC_PRICE);
        hsk = new MockAggregator(address(this), "HSK/USD", HSK_PRICE);
        guard.setFeed(BTC, address(btc));
        guard.setFeed(keccak256("HSK/USD"), address(hsk));
        vault = new BondVault(guard);

        vm.deal(operator, 100 ether);
        vm.deal(buyer, 1 ether);
        vm.startPrank(operator);
        agentId = vault.registerAgent(seller, payTo, 500, 45, "ipfs://signaldesk");
        vault.depositBond{value: 10 ether}(agentId);
        vm.stopPrank();
    }

    // ------------------------------------------------------------ helpers

    function _quote(bytes32 id) internal view returns (BondVault.Quote memory q) {
        q = BondVault.Quote(id, agentId, buyer, BTC, 10, uint64(block.timestamp + 45));
    }

    function _signQuote(BondVault.Quote memory q, uint256 pk) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, vault.hashQuote(q));
        return abi.encodePacked(r, s, v);
    }

    function _delivery(bytes32 id, uint256 price) internal view returns (BondVault.Delivery memory d) {
        d = BondVault.Delivery(id, keccak256("payload"), price, uint64(block.timestamp));
    }

    function _signDelivery(BondVault.Delivery memory d, uint256 pk) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, vault.hashDelivery(d));
        return abi.encodePacked(r, s, v);
    }

    function _bind(bytes32 id) internal returns (BondVault.Quote memory q) {
        q = _quote(id);
        bytes memory sig = _signQuote(q, sellerPk);
        vm.prank(buyer);
        vault.bindOrder(q, sig);
    }

    function _state(bytes32 id) internal view returns (BondVault.OrderState st) {
        (,,,,,, st,,,,) = vault.orders(id);
    }

    function _locked(bytes32 id) internal view returns (uint256 l) {
        (,,,,, l,,,,,) = vault.orders(id);
    }

    // -------------------------------------------------------------- tests

    function test_compensationIs120PercentInHsk() public view {
        // 10 cents * 120% = 12 cents at $0.079928 = ~1.5013 HSK
        uint256 c = vault.quoteCompensationHsk(10);
        assertApproxEqRel(c, 1.5013e18, 0.001e18);
    }

    function test_bindLocksBond() public {
        _bind("o1");
        assertEq(uint8(_state("o1")), uint8(BondVault.OrderState.Bound));
        assertEq(vault.freeBond(agentId), 10 ether - _locked("o1"));
    }

    function test_honestDeliveryPasses() public {
        _bind("o1");
        BondVault.Delivery memory d = _delivery("o1", uint256(BTC_PRICE) * 1015 / 1000); // +1.5%
        vault.deliver(d, _signDelivery(d, sellerPk));
        uint256 before = buyer.balance;
        vm.prank(stranger);
        vault.settle("o1");
        assertEq(uint8(_state("o1")), uint8(BondVault.OrderState.Passed));
        assertEq(buyer.balance, before);
        assertEq(vault.freeBond(agentId), 10 ether);
        (,,,,,,, uint64 passed,,,) = vault.agents(agentId);
        assertEq(passed, 1);
    }

    function test_spoofedPriceSlashesAndPaysBuyer() public {
        _bind("o1");
        uint256 lock = _locked("o1");
        BondVault.Delivery memory d = _delivery("o1", uint256(BTC_PRICE) * 115 / 100); // +15%
        vault.deliver(d, _signDelivery(d, sellerPk));
        uint256 before = buyer.balance;
        vm.prank(stranger); // permissionless
        vault.settle("o1");
        assertEq(uint8(_state("o1")), uint8(BondVault.OrderState.Slashed));
        assertEq(buyer.balance, before + lock);
        (,,,,, uint256 bond, uint256 locked,, uint64 slashed,,) = vault.agents(agentId);
        assertEq(bond, 10 ether - lock);
        assertEq(locked, 0);
        assertEq(slashed, 1);
    }

    function test_ghostSellerTimeoutSlash() public {
        _bind("o1");
        uint256 lock = _locked("o1");
        vm.expectRevert(BondVault.NotExpired.selector);
        vault.claimTimeout("o1");
        vm.warp(block.timestamp + 46);
        uint256 before = buyer.balance;
        vm.prank(stranger);
        vault.claimTimeout("o1");
        assertEq(buyer.balance, before + lock);
        assertEq(uint8(_state("o1")), uint8(BondVault.OrderState.Slashed));
    }

    function test_lateDeliveryRejected() public {
        _bind("o1");
        vm.warp(block.timestamp + 46);
        BondVault.Delivery memory d = _delivery("o1", uint256(BTC_PRICE));
        bytes memory sig = _signDelivery(d, sellerPk);
        vm.expectRevert(BondVault.Expired.selector);
        vault.deliver(d, sig);
    }

    /// Unpaid-order griefing defence: seller answers an unpaid order with an honest signed notice → no timeout slash.
    function test_unpaidOrderDefence() public {
        _bind("o1");
        BondVault.Delivery memory d =
            BondVault.Delivery("o1", keccak256("UNPAID"), uint256(BTC_PRICE), uint64(block.timestamp));
        vault.deliver(d, _signDelivery(d, sellerPk));
        vm.warp(block.timestamp + 46);
        vm.expectRevert(abi.encodeWithSelector(BondVault.BadState.selector, BondVault.OrderState.Delivered));
        vault.claimTimeout("o1");
        vault.settle("o1");
        assertEq(uint8(_state("o1")), uint8(BondVault.OrderState.Passed));
    }

    function test_cannotBindWithoutSellerSignature() public {
        BondVault.Quote memory q = _quote("o1");
        bytes memory sig = _signQuote(q, 0xBAD);
        vm.prank(buyer);
        vm.expectRevert(BondVault.BadSignature.selector);
        vault.bindOrder(q, sig);
    }

    function test_onlyBuyerCanBind() public {
        BondVault.Quote memory q = _quote("o1");
        bytes memory sig = _signQuote(q, sellerPk);
        vm.prank(stranger);
        vm.expectRevert(BondVault.NotBuyer.selector);
        vault.bindOrder(q, sig);
    }

    function test_noReplayOrDoubleSettle() public {
        BondVault.Quote memory q = _bind("o1");
        bytes memory sig = _signQuote(q, sellerPk);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(BondVault.BadState.selector, BondVault.OrderState.Bound));
        vault.bindOrder(q, sig);

        BondVault.Delivery memory d = _delivery("o1", uint256(BTC_PRICE) * 2);
        vault.deliver(d, _signDelivery(d, sellerPk));
        vault.settle("o1");
        vm.expectRevert(abi.encodeWithSelector(BondVault.BadState.selector, BondVault.OrderState.Slashed));
        vault.settle("o1");
    }

    function test_forgedDeliveryRejected() public {
        _bind("o1");
        BondVault.Delivery memory d = _delivery("o1", uint256(BTC_PRICE) * 2);
        bytes memory sig = _signDelivery(d, 0xBAD);
        vm.expectRevert(BondVault.BadSignature.selector);
        vault.deliver(d, sig);
    }

    function test_settleWindowProtectsHonestSeller() public {
        _bind("o1");
        BondVault.Delivery memory d = _delivery("o1", uint256(BTC_PRICE));
        vault.deliver(d, _signDelivery(d, sellerPk));
        // buyer waits for the market to move 20% hoping to slash; after the window it always passes
        vm.warp(block.timestamp + 31 minutes);
        btc.setAnswer(BTC_PRICE * 120 / 100);
        vault.settle("o1");
        assertEq(uint8(_state("o1")), uint8(BondVault.OrderState.Passed));
    }

    function test_staleOracleReverts() public {
        guard.setMaxStaleness(1 hours);
        _bind("o1"); // HSK feed fresh at bind
        vm.warp(block.timestamp + 2 hours);
        hsk.setAnswer(HSK_PRICE); // keep HSK fresh, BTC goes stale
        BondVault.Delivery memory d = _delivery("o1", uint256(BTC_PRICE));
        // deadline passed, so bind a new order instead
        BondVault.Quote memory q = _quote("o2");
        bytes memory qs = _signQuote(q, sellerPk);
        vm.prank(buyer);
        vault.bindOrder(q, qs);
        d = _delivery("o2", uint256(BTC_PRICE));
        vault.deliver(d, _signDelivery(d, sellerPk));
        vm.expectRevert();
        vault.settle("o2");
    }

    function test_injectionIsStrikeOnly() public {
        _bind("o1");
        uint256 before = buyer.balance;
        vm.prank(stranger);
        vm.expectRevert(BondVault.NotBuyer.selector);
        vault.flagInjection("o1", keccak256("evidence"));
        vm.prank(buyer);
        vault.flagInjection("o1", keccak256("evidence"));
        vm.prank(buyer);
        vm.expectRevert(BondVault.AlreadySet.selector);
        vault.flagInjection("o1", keccak256("evidence"));
        (,,,,,,,,, uint64 strikes,) = vault.agents(agentId);
        assertEq(strikes, 1);
        assertEq(buyer.balance, before);
    }

    function test_withdrawTimelockAndLockedBond() public {
        _bind("o1");
        uint256 lock = _locked("o1");
        vm.startPrank(operator);
        vault.requestWithdraw(agentId, 10 ether);
        vm.expectRevert(BondVault.WithdrawNotReady.selector);
        vault.executeWithdraw(agentId);
        vm.warp(block.timestamp + 10 minutes);
        // locked compensation cannot leave the vault
        vm.expectRevert(abi.encodeWithSelector(BondVault.InsufficientFreeBond.selector, 10 ether - lock, 10 ether));
        vault.executeWithdraw(agentId);
        vault.requestWithdraw(agentId, 10 ether - lock);
        vm.warp(block.timestamp + 10 minutes);
        vault.executeWithdraw(agentId);
        vm.stopPrank();
        assertEq(vault.freeBond(agentId), 0);
    }

    function test_onlyOperatorWithdraws() public {
        vm.prank(stranger);
        vm.expectRevert(BondVault.NotOperator.selector);
        vault.requestWithdraw(agentId, 1 ether);
    }

    function test_insufficientBondCannotBind() public {
        vm.prank(operator);
        uint256 poorId = vault.registerAgent(seller, payTo, 500, 45, "");
        BondVault.Quote memory q = BondVault.Quote("o9", poorId, buyer, BTC, 10, uint64(block.timestamp + 45));
        bytes memory sig = _signQuote(q, sellerPk);
        vm.prank(buyer);
        vm.expectRevert();
        vault.bindOrder(q, sig);
    }

    function test_attachPaymentOnlyBuyerOnce() public {
        _bind("o1");
        vm.prank(stranger);
        vm.expectRevert(BondVault.NotBuyer.selector);
        vault.attachPayment("o1", keccak256("pay_123"));
        vm.startPrank(buyer);
        vault.attachPayment("o1", keccak256("pay_123"));
        vm.expectRevert(BondVault.AlreadySet.selector);
        vault.attachPayment("o1", keccak256("pay_456"));
        vm.stopPrank();
    }

    function testFuzz_deviationBoundary(uint16 bpsMove) public {
        vm.assume(bpsMove <= 3000);
        _bind("o1");
        uint256 reported = uint256(BTC_PRICE) * (10_000 + bpsMove) / 10_000;
        BondVault.Delivery memory d = _delivery("o1", reported);
        vault.deliver(d, _signDelivery(d, sellerPk));
        vault.settle("o1");
        BondVault.OrderState st = _state("o1");
        if (bpsMove <= 500) assertEq(uint8(st), uint8(BondVault.OrderState.Passed));
        else if (bpsMove > 501) assertEq(uint8(st), uint8(BondVault.OrderState.Slashed));
    }
}
