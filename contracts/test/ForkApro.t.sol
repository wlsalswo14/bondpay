// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {OracleGuard, IAggregatorV3} from "../src/OracleGuard.sol";
import {BondVault} from "../src/BondVault.sol";

/// Mainnet fork: forge test --match-contract ForkMainnet --fork-url https://mainnet.hsk.xyz -vv
contract ForkMainnetTest is Test {
    address constant APRO_BTC_USD = 0x204ED500ab56A2E19B051561258E3A45c850360F;
    address constant APRO_HSK_USD = 0x86CE42c1b714149Dc3A7b17169EF67b5F78A224b;
    address constant WHSK = 0xB210D2120d57b758EE163cFfb43e73728c471Cf1;
    address constant WBTC = 0x6119CA49a79f5825C8B345F8d7aC36B272565b14;
    address constant USDT = 0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029;
    address constant POOL_WHSK_USDT = 0x4ff515761864e7838B0AdB8b5b2B8B7A068905dC;
    address constant POOL_WBTC_USDT = 0xd9EA2cE468957Ba49cCC38C4758Ed6ecD561449A;

    function test_hskSwapTwapMatchesApro() public {
        if (block.chainid != 177) return;
        OracleGuard g = new OracleGuard(address(this));
        g.setTwapSource(keccak256("BTC/USD"), POOL_WBTC_USDT, WBTC, USDT, 1800);
        g.setTwapSource(keccak256("HSK/USD"), POOL_WHSK_USDT, WHSK, USDT, 1800);
        (uint256 btc,) = g.price(keccak256("BTC/USD"));
        (uint256 hsk,) = g.price(keccak256("HSK/USD"));
        console.log("HSKSwap TWAP BTC/USD (8dp)", btc);
        console.log("HSKSwap TWAP HSK/USD (8dp)", hsk);

        // APRO read as EOA (tx.origin == msg.sender) for comparison
        vm.startPrank(address(0xBEEF), address(0xBEEF));
        (, int256 aBtc,,,) = IAggregatorV3(APRO_BTC_USD).latestRoundData();
        (, int256 aHsk,,,) = IAggregatorV3(APRO_HSK_USD).latestRoundData();
        vm.stopPrank();
        console.log("APRO BTC/USD (8dp)", uint256(aBtc));
        console.log("APRO HSK/USD (8dp)", uint256(aHsk));
        assertApproxEqRel(btc, uint256(aBtc), 0.05e18);
        assertApproxEqRel(hsk, uint256(aHsk), 0.05e18);

        BondVault v = new BondVault(g);
        console.log("compensation for $0.10 (wei HSK)", v.quoteCompensationHsk(10));
    }

    /// Documents the finding: APRO feeds on HSK mainnet reject reads from non-allowlisted contracts.
    function test_aproGatesContractReads() public {
        if (block.chainid != 177) return;
        OracleGuard g = new OracleGuard(address(this));
        g.setFeed(keccak256("BTC/USD"), APRO_BTC_USD);
        vm.expectRevert(bytes("No access"));
        g.price(keccak256("BTC/USD"));
    }
}
