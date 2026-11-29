// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {BondVault} from "../src/BondVault.sol";
import {OracleGuard} from "../src/OracleGuard.sol";
import {MockAggregator} from "../src/MockAggregator.sol";

/// Usage (Git Bash):
///   mainnet (HSKSwap TWAP oracle):
///     ORACLE_MODE=twap forge script script/Deploy.s.sol --rpc-url hsk --broadcast --private-key $DEPLOYER_PK
///   testnet / local (MockAggregator updated by the agent keeper):
///     ORACLE_MODE=mock KEEPER=0x... BTC_PRICE8=5911565671000 HSK_PRICE8=7966900 \
///     forge script script/Deploy.s.sol --rpc-url hsk_testnet --broadcast --private-key $DEPLOYER_PK
/// Writes ../shared/deployments/<chainId>.json
contract Deploy is Script {
    // HSK mainnet (chainId 177)
    address constant WHSK = 0xB210D2120d57b758EE163cFfb43e73728c471Cf1;
    address constant WBTC = 0x6119CA49a79f5825C8B345F8d7aC36B272565b14;
    address constant USDT = 0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029;
    address constant POOL_WHSK_USDT = 0x4ff515761864e7838B0AdB8b5b2B8B7A068905dC;
    address constant POOL_WBTC_USDT = 0xd9EA2cE468957Ba49cCC38C4758Ed6ecD561449A;

    function run() external {
        string memory mode = vm.envOr("ORACLE_MODE", string("mock"));
        uint32 window = uint32(vm.envOr("TWAP_WINDOW", uint256(1800)));
        bytes32 btcKey = keccak256("BTC/USD");
        bytes32 hskKey = keccak256("HSK/USD");

        vm.startBroadcast();
        address deployer = msg.sender;
        OracleGuard guard = new OracleGuard(deployer);
        address btcFeed;
        address hskFeed;
        bool isMock = keccak256(bytes(mode)) == keccak256("mock");
        if (isMock) {
            address keeper = vm.envOr("KEEPER", deployer);
            MockAggregator btc =
                new MockAggregator(keeper, "BTC/USD (testnet mock)", int256(vm.envOr("BTC_PRICE8", uint256(5911565671000))));
            MockAggregator hsk =
                new MockAggregator(keeper, "HSK/USD (testnet mock)", int256(vm.envOr("HSK_PRICE8", uint256(7966900))));
            guard.setFeed(btcKey, address(btc));
            guard.setFeed(hskKey, address(hsk));
            btcFeed = address(btc);
            hskFeed = address(hsk);
        } else {
            guard.setTwapSource(btcKey, POOL_WBTC_USDT, WBTC, USDT, window);
            guard.setTwapSource(hskKey, POOL_WHSK_USDT, WHSK, USDT, window);
            btcFeed = POOL_WBTC_USDT;
            hskFeed = POOL_WHSK_USDT;
        }
        BondVault vault = new BondVault(guard);
        vm.stopBroadcast();

        string memory k = "deploy";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeUint(k, "deployBlock", block.number);
        vm.serializeAddress(k, "deployer", deployer);
        vm.serializeString(k, "oracleMode", isMock ? "mock" : "hskswap-twap");
        vm.serializeUint(k, "twapWindow", isMock ? 0 : window);
        vm.serializeAddress(k, "OracleGuard", address(guard));
        string memory feeds = "feeds";
        vm.serializeAddress(feeds, "BTC_USD", btcFeed);
        string memory feedsJson = vm.serializeAddress(feeds, "HSK_USD", hskFeed);
        vm.serializeString(k, "feeds", feedsJson);
        string memory out = vm.serializeAddress(k, "BondVault", address(vault));
        string memory path = string.concat(vm.projectRoot(), "/../shared/deployments/", vm.toString(block.chainid), ".json");
        vm.writeJson(out, path);
        console.log("OracleGuard", address(guard));
        console.log("BondVault", address(vault));
        console.log("written", path);
    }
}
