// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {TickMath} from "v3-core/contracts/libraries/TickMath.sol";
import {FullMath} from "v3-core/contracts/libraries/FullMath.sol";

/// @notice Minimal AggregatorV3 interface (APRO push feeds on HSK Chain implement it).
interface IAggregatorV3 {
    function decimals() external view returns (uint8);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/// @notice Minimal HSKSwap (Uniswap V3 fork) pool interface.
interface IHskSwapPool {
    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s);
    function token0() external view returns (address);
    function token1() external view returns (address);
}

interface IERC20Decimals {
    function decimals() external view returns (uint8);
}

/// @title OracleGuard
/// @notice Price source for BondVault. Per asset, one of:
///   - APRO push feed (AggregatorV3). On HSK mainnet APRO gates contract reads behind an access list,
///     so it is usable on-chain only after APRO allowlists this contract.
///   - HSKSwap V3 pool TWAP (permissionless). Price of `base` in `quote` (USDT ≈ USD) over `window` seconds.
///   Always normalised to 8 decimals. Rejects stale or non-positive answers.
contract OracleGuard is Ownable {
    bytes32 public constant HSK_USD = keccak256("HSK/USD");
    bytes32 public constant BTC_USD = keccak256("BTC/USD");

    enum Kind {
        None,
        Aggregator,
        HskSwapTwap
    }

    struct Source {
        Kind kind;
        address target; // feed or pool
        address base;
        address quote;
        uint8 baseDecimals;
        uint8 quoteDecimals;
        uint32 window;
    }

    mapping(bytes32 asset => Source) public sources;

    /// @dev APRO feeds on HSK mainnet push on 2% deviation or a 24h heartbeat.
    uint256 public maxStaleness = 26 hours;

    error NoFeed(bytes32 asset);
    error BadPrice();
    error StalePrice(uint256 updatedAt);
    error BadSource();

    event FeedSet(bytes32 indexed asset, address feed);
    event TwapSourceSet(bytes32 indexed asset, address pool, address base, address quote, uint32 window);
    event MaxStalenessSet(uint256 seconds_);

    constructor(address owner_) Ownable(owner_) {}

    // --------------------------------------------------------------- admin

    function setFeed(bytes32 asset, address feed) external onlyOwner {
        if (feed == address(0)) revert BadSource();
        sources[asset] = Source(Kind.Aggregator, feed, address(0), address(0), 0, 0, 0);
        emit FeedSet(asset, feed);
    }

    function setTwapSource(bytes32 asset, address pool, address base, address quote, uint32 window)
        external
        onlyOwner
    {
        if (pool == address(0) || window == 0) revert BadSource();
        address t0 = IHskSwapPool(pool).token0();
        address t1 = IHskSwapPool(pool).token1();
        if (!((base == t0 && quote == t1) || (base == t1 && quote == t0))) revert BadSource();
        sources[asset] = Source(
            Kind.HskSwapTwap,
            pool,
            base,
            quote,
            IERC20Decimals(base).decimals(),
            IERC20Decimals(quote).decimals(),
            window
        );
        emit TwapSourceSet(asset, pool, base, quote, window);
    }

    function setMaxStaleness(uint256 seconds_) external onlyOwner {
        maxStaleness = seconds_;
        emit MaxStalenessSet(seconds_);
    }

    // --------------------------------------------------------------- views

    /// @return price8 price with 8 decimals
    /// @return updatedAt feed timestamp (block.timestamp for TWAP sources)
    function price(bytes32 asset) public view returns (uint256 price8, uint256 updatedAt) {
        Source memory s = sources[asset];
        if (s.kind == Kind.Aggregator) return _aggregatorPrice(s.target);
        if (s.kind == Kind.HskSwapTwap) return (_twapPrice(s), block.timestamp);
        revert NoFeed(asset);
    }

    /// @notice Absolute deviation of `reported8` from the oracle price, in basis points of the oracle price.
    function deviationBps(bytes32 asset, uint256 reported8)
        external
        view
        returns (uint256 bps, uint256 oracle8, uint256 updatedAt)
    {
        (oracle8, updatedAt) = price(asset);
        uint256 diff = reported8 > oracle8 ? reported8 - oracle8 : oracle8 - reported8;
        bps = (diff * 10_000) / oracle8;
    }

    /// @notice Converts US cents to HSK wei at the HSK/USD price.
    /// cents/100 USD ÷ (p8/1e8 USD per HSK) × 1e18 wei = cents × 1e24 / p8
    function usdCentsToHsk(uint256 usdCents) external view returns (uint256 hskWei) {
        (uint256 p8,) = price(HSK_USD);
        hskWei = (usdCents * 1e24) / p8;
    }

    // ------------------------------------------------------------ internal

    function _aggregatorPrice(address feed) internal view returns (uint256 price8, uint256 updatedAt) {
        (, int256 answer,, uint256 upd,) = IAggregatorV3(feed).latestRoundData();
        if (answer <= 0) revert BadPrice();
        if (block.timestamp > upd && block.timestamp - upd > maxStaleness) revert StalePrice(upd);
        uint8 d = IAggregatorV3(feed).decimals();
        uint256 a = uint256(answer);
        if (d == 8) price8 = a;
        else if (d > 8) price8 = a / 10 ** (d - 8);
        else price8 = a * 10 ** (8 - d);
        if (price8 == 0) revert BadPrice();
        updatedAt = upd;
    }

    function _twapPrice(Source memory s) internal view returns (uint256 price8) {
        uint32[] memory ago = new uint32[](2);
        ago[0] = s.window;
        ago[1] = 0;
        (int56[] memory cum,) = IHskSwapPool(s.target).observe(ago);
        int56 delta = cum[1] - cum[0];
        int24 meanTick = int24(delta / int56(uint56(s.window)));
        if (delta < 0 && (delta % int56(uint56(s.window)) != 0)) meanTick--;

        uint128 baseAmount = uint128(10 ** s.baseDecimals);
        uint256 quoteAmount = _quoteAtTick(meanTick, baseAmount, s.base, s.quote);
        price8 = (quoteAmount * 1e8) / (10 ** s.quoteDecimals);
        if (price8 == 0) revert BadPrice();
    }

    /// @dev Uniswap V3 OracleLibrary.getQuoteAtTick
    function _quoteAtTick(int24 tick, uint128 baseAmount, address base, address quote)
        internal
        pure
        returns (uint256 quoteAmount)
    {
        uint160 sqrtRatioX96 = TickMath.getSqrtRatioAtTick(tick);
        if (sqrtRatioX96 <= type(uint128).max) {
            uint256 ratioX192 = uint256(sqrtRatioX96) * sqrtRatioX96;
            quoteAmount = base < quote
                ? FullMath.mulDiv(ratioX192, baseAmount, 1 << 192)
                : FullMath.mulDiv(1 << 192, baseAmount, ratioX192);
        } else {
            uint256 ratioX128 = FullMath.mulDiv(sqrtRatioX96, sqrtRatioX96, 1 << 64);
            quoteAmount = base < quote
                ? FullMath.mulDiv(ratioX128, baseAmount, 1 << 128)
                : FullMath.mulDiv(1 << 128, baseAmount, ratioX128);
        }
    }
}
