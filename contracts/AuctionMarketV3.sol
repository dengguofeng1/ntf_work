// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./AuctionMarketV2.sol";

/**
 * @title AuctionMarketV3
 * @notice 在 V2 基础上新增功能：
 *   1. 最小出价增幅：每次出价必须比当前最高价高出至少 minBidIncrement（USD18）
 *   2. 买家退款保护：被超价时资金立即存入 pendingReturns（V1 已有，V3 明确记录）
 *   3. version() 返回 "3.0.0"
 *
 * @dev 新变量只追加在 V2 存储末尾，不修改任何 V1/V2 变量顺序。
 */
contract AuctionMarketV3 is AuctionMarketV2 {

    // ── V3 新增存储变量（只追加）─────────────────────────────────────────────

    /// @notice 每次出价必须超过当前最高价的最小增幅（USD18，0=不限制）
    uint256 public minBidIncrement;

    // ── V3 事件 ───────────────────────────────────────────────────────────────

    event MinBidIncrementUpdated(uint256 oldValue, uint256 newValue);

    // ── V3 错误 ───────────────────────────────────────────────────────────────

    error BidIncrementTooSmall(uint256 bidUsd, uint256 requiredUsd);

    // ── V3 初始化（升级后调用一次）────────────────────────────────────────────

    /**
     * @param _minBidIncrementCents 最小增幅，以美元分为单位（如 100 = $1.00）
     * @custom:oz-upgrades-validate-as-initializer
     */
    function initializeV3(uint256 _minBidIncrementCents) external reinitializer(3) {
        __Ownable_init(owner());
        __ReentrancyGuard_init();
        minBidIncrement = _minBidIncrementCents * 1e16; // 美元分 → USD18
    }

    // ── V3 管理员功能 ─────────────────────────────────────────────────────────

    function setMinBidIncrement(uint256 _cents) external onlyOwner {
        uint256 old = minBidIncrement;
        minBidIncrement = _cents * 1e16;
        emit MinBidIncrementUpdated(old, minBidIncrement);
    }

    // ── V3 覆盖：_processBid 加入增幅检查 ────────────────────────────────────

    function _processBid(
        uint256 auctionId,
        address token,
        uint256 amount,
        uint256 usdValue
    ) internal override {
        if (minBidIncrement > 0) {
            Auction storage a = auctions[auctionId];
            uint256 startUsd18  = a.startPrice * 1e16;
            uint256 currentBest = a.highestBidUsd > 0 ? a.highestBidUsd : startUsd18;
            uint256 required    = currentBest + minBidIncrement;
            if (usdValue < required) revert BidIncrementTooSmall(usdValue, required);
        }
        super._processBid(auctionId, token, amount, usdValue);
    }

    // ── 版本标识 ──────────────────────────────────────────────────────────────

    function version() external pure override returns (string memory) {
        return "3.0.0";
    }
}
