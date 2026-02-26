// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";

/**
 * @title MockV3Aggregator
 * @dev 一个模拟的 Chainlink AggregatorV3 价格预言机，用于本地/测试环境。
 *      允许手动更新价格以模拟预言机更新。
 */
contract MockV3Aggregator is AggregatorV3Interface {
    uint8 private _decimals;
    int256 private _latestAnswer;
    uint256 private _latestTimestamp;
    uint80 private _latestRound;
    string private _description;

    constructor(uint8 decimalsValue, int256 initialAnswer, string memory feedDescription) {
        _decimals = decimalsValue;
        _latestAnswer = initialAnswer;
        _latestTimestamp = block.timestamp;
        _latestRound = 1;
        _description = feedDescription;
    }

    /**
     * @notice Update the mock price (for testing).
     */
    function updateAnswer(int256 newAnswer) external {
        _latestAnswer = newAnswer;
        _latestTimestamp = block.timestamp;
        _latestRound++;
    }

    // ── AggregatorV3Interface 实现 ─────────────────────────────────────────

    function decimals() external view override returns (uint8) {
        return _decimals;
    }

    function description() external view override returns (string memory) {
        return _description;
    }

    function version() external pure override returns (uint256) {
        return 3;
    }

    function getRoundData(uint80 _roundId)
        external
        view
        override
        returns (
            uint80 roundId,
            int256 answer,
            uint256 startedAt,
            uint256 updatedAt,
            uint80 answeredInRound
        )
    {
        return (_roundId, _latestAnswer, _latestTimestamp, _latestTimestamp, _roundId);
    }

    function latestRoundData()
        external
        view
        override
        returns (
            uint80 roundId,
            int256 answer,
            uint256 startedAt,
            uint256 updatedAt,
            uint80 answeredInRound
        )
    {
        return (
            _latestRound,
            _latestAnswer,
            _latestTimestamp,
            _latestTimestamp,
            _latestRound
        );
    }
}
