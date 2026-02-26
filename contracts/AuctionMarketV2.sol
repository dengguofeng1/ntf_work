// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./AuctionMarket.sol";

/**
 * @title AuctionMarketV2
 * @notice AuctionMarket 的升级版本，新增功能：
 *   1. 拍卖延长（"防狙击"）：如果在截止时间前 `extensionWindow` 秒内有人出价，
 *      拍卖结束时间将延长 `extensionWindow` 秒。
 *   2. 保留价支持：卖家可以设置秘密保留价；如果未达到，最高出价者仍获胜，
 *      但会触发保留价未达成的事件。
 *   3. `version()` 视图函数用于链上版本识别。
 *
 * @dev 继承 AuctionMarket 的所有存储和逻辑。
 *      新的存储变量追加在末尾以保持布局兼容。
 */
contract AuctionMarketV2 is AuctionMarket {
    // ─────────────────────────────────────────────────────────────────────────────
    //  V2 新存储变量（只追加 - 永远不要重新排序 / 删除 V1 变量）
    // ─────────────────────────────────────────────────────────────────────────────

    /// @notice 当最后时刻有人出价时，拍卖延长的时间（秒）。
    uint256 public extensionWindow;

    /// @notice 拍卖ID → 保留价（USD18，0 = 无保留价）。
    mapping(uint256 => uint256) public reservePriceUsd18;

    // ─────────────────────────────────────────────────────────────────────────────
    //  V2 事件
    // ─────────────────────────────────────────────────────────────────────────────

    event AuctionExtended(uint256 indexed auctionId, uint256 newEndTime);
    event ReserveNotMet(uint256 indexed auctionId, uint256 highestBidUsd18, uint256 reserveUsd18);

    // ─────────────────────────────────────────────────────────────────────────────
    //  V2 初始化函数（升级后调用一次）
    // ─────────────────────────────────────────────────────────────────────────────

    /**
     * @notice V2 重新初始化函数 - 设置防狙击延长窗口。
     * @dev 同时重新调用 OwnableUpgradeable 和 ReentrancyGuardUpgradeable 的初始化函数
     *      以满足 OZ 升级安全验证器的要求（可以安全地再次调用：
     *      拥有者设置为当前拥有者，守卫在交易之间重置为 NOT_ENTERED）。
     * @param _extensionWindow 当出价接近截止时间时延长的时间（秒），例如 300 = 5 分钟。
     * @custom:oz-upgrades-validate-as-initializer
     */
    function initializeV2(uint256 _extensionWindow) external reinitializer(2) {
        __Ownable_init(owner());      // 重新设置拥有者为当前值（语义上无操作）
        __ReentrancyGuard_init();     // 重置为 NOT_ENTERED（在交易之间是安全的）
        extensionWindow = _extensionWindow;
    }

    // ─────────────────────────────────────────────────────────────────────────────
    //  V2 管理员功能
    // ─────────────────────────────────────────────────────────────────────────────

    /**
     * @notice 更新防狙击延长窗口。
     */
    function setExtensionWindow(uint256 _extensionWindow) external onlyOwner {
        extensionWindow = _extensionWindow;
    }

    /**
     * @notice 为拍卖设置保留价（以美元分为单位）。
     * @param auctionId     目标拍卖。
     * @param reserveCents  保留价，以美元分为单位（例如 10000 = $100.00）。
     */
    function setReservePrice(uint256 auctionId, uint256 reserveCents) external {
        Auction storage a = auctions[auctionId];
        require(a.seller == msg.sender, "Not seller");
        require(!a.ended, "Auction ended");
        reservePriceUsd18[auctionId] = reserveCents * 1e16; // 分 → 18 位小数
    }

    // ─────────────────────────────────────────────────────────────────────────────
    //  V2 覆盖：bidWithEth - 添加防狙击逻辑
    // ─────────────────────────────────────────────────────────────────────────────

    /**
     * @notice 用 ETH 出价；如果在截止时间附近出价则延长拍卖（防狙击）。
     */
    function bidWithEth(uint256 auctionId)
        external
        payable
        override
        whenNotPaused
        nonReentrant
        auctionExists(auctionId)
        auctionActive(auctionId)
    {
        uint256 usdValue = _ethToUsd18(msg.value);
        _processBid(auctionId, address(0), msg.value, usdValue);
        _maybeExtend(auctionId);
    }

    /**
     * @notice 用 ERC20 出价；如果在截止时间附近出价则延长拍卖（防狙击）。
     */
    function bidWithToken(
        uint256 auctionId,
        address token,
        uint256 amount
    )
        external
        override
        whenNotPaused
        nonReentrant
        auctionExists(auctionId)
        auctionActive(auctionId)
    {
        if (address(tokenFeeds[token]) == address(0)) revert TokenNotSupported(token);
        uint256 usdValue = _tokenToUsd18(token, amount);
        IERC20(token).transferFrom(msg.sender, address(this), amount);
        _processBid(auctionId, token, amount, usdValue);
        _maybeExtend(auctionId);
    }

    // ─────────────────────────────────────────────────────────────────────────────
    //  V2 覆盖：endAuction - 如适用则触发 ReserveNotMet 事件
    // ─────────────────────────────────────────────────────────────────────────────

    function endAuction(uint256 auctionId)
        external
        override
        nonReentrant
        auctionExists(auctionId)
    {
        Auction storage a = auctions[auctionId];
        if (a.ended) revert AuctionAlreadyEnded(auctionId);
        if (block.timestamp < a.endTime) revert AuctionStillRunning(auctionId);

        a.ended = true;

        uint256 reserve = reservePriceUsd18[auctionId];
        bool reserveMet = (reserve == 0 || a.highestBidUsd >= reserve);

        if (a.highestBidder == address(0) || !reserveMet) {
            // 无人出价或保留价未达成 - 将 NFT 和资金退还给所有者
            IERC721(a.nftContract).transferFrom(address(this), a.seller, a.tokenId);

            if (!reserveMet && a.highestBidder != address(0)) {
                // 退还最高出价者
                pendingReturns[auctionId][a.highestBidder][a.highestBidToken] += a.highestBidAmount;
                emit ReserveNotMet(auctionId, a.highestBidUsd, reserve);
            }
        } else {
            uint256 fee = (a.highestBidAmount * feeBps) / 10_000;
            uint256 sellerProceeds = a.highestBidAmount - fee;
            accumulatedFees[a.highestBidToken] += fee;

            IERC721(a.nftContract).transferFrom(address(this), a.highestBidder, a.tokenId);
            _transfer(a.highestBidToken, payable(a.seller), sellerProceeds);
        }

        emit AuctionEnded(auctionId, a.highestBidder, a.highestBidToken, a.highestBidAmount, a.highestBidUsd);
    }

    // ─────────────────────────────────────────────────────────────────────────────
    //  V2 辅助函数
    // ─────────────────────────────────────────────────────────────────────────────

    function _maybeExtend(uint256 auctionId) internal {
        if (extensionWindow == 0) return;
        Auction storage a = auctions[auctionId];
        if (block.timestamp + extensionWindow >= a.endTime) {
            a.endTime = block.timestamp + extensionWindow;
            emit AuctionExtended(auctionId, a.endTime);
        }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    //  版本标识符
    // ─────────────────────────────────────────────────────────────────────────────

    function version() external pure virtual returns (string memory) {
        return "2.0.0";
    }
}
