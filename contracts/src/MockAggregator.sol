// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @notice TESTNET ONLY. AggregatorV3-compatible feed updated by the BondPay keeper,
///         used because APRO's HSK testnet feeds are stale / missing. Mainnet uses real APRO feeds.
contract MockAggregator is Ownable {
    uint8 public constant decimals = 8;
    string public description;
    int256 private _answer;
    uint256 private _updatedAt;
    uint80 private _roundId;

    event AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt);

    constructor(address owner_, string memory description_, int256 initialAnswer) Ownable(owner_) {
        description = description_;
        _set(initialAnswer);
    }

    function setAnswer(int256 answer) external onlyOwner {
        _set(answer);
    }

    function _set(int256 answer) internal {
        _answer = answer;
        _updatedAt = block.timestamp;
        _roundId++;
        emit AnswerUpdated(answer, _roundId, block.timestamp);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (_roundId, _answer, _updatedAt, _updatedAt, _roundId);
    }
}
