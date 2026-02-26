// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/utils/ReentrancyGuardUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";

/**
 * @title AuctionMarket (V1)
 * @notice NFT 拍卖市场，支持用 ETH 或白名单中的 ERC20 代币出价。
 *         所有出价都通过 Chainlink 价格预言机换算成美元进行比较，
 *         这样无论用户使用哪种货币，都能公平比较。
 *
 * @dev 通过 UUPS 模式（ERC-1967 代理）实现可升级。
 *      升级时必须保持存储布局不变——永远不要重新排序或删除变量。
 */
contract AuctionMarket is
    Initializable,
    OwnableUpgradeable,
    UUPSUpgradeable,
    ReentrancyGuardUpgradeable,
    PausableUpgradeable
{
    // ─────────────────────────────────────────────────────────────────────────────
    //  存储变量
    // ─────────────────────────────────────────────────────────────────────────────

    /// @notice Chainlink ETH/USD 价格预言机（8 位小数）。
    AggregatorV3Interface public ethUsdFeed;

    /// @notice 代币地址 → Chainlink 价格预言机（代币/USD，8 位小数）。
    mapping(address => AggregatorV3Interface) public tokenFeeds;

    /// @notice 平台手续费，以基点计算（100 = 1%）。
    uint256 public feeBps;

    /// @notice 每种货币累积的手续费（address(0) = ETH）。
    mapping(address => uint256) public accumulatedFees;

    struct Auction {
        address seller;
        address nftContract;
        uint256 tokenId;
        uint256 startPrice;   // 以美元分为单位（1e2 = $1）
        uint256 endTime;
        address highestBidder;
        uint256 highestBidUsd; // 当前最高出价的美元价值（18 位小数）
        address highestBidToken; // address(0) = ETH
        uint256 highestBidAmount; // 原始代币 / ETH 数量
        bool ended;
    }

    uint256 public auctionCount;
    mapping(uint256 => Auction) public auctions;

    /// @dev 被超价竞拍者的待退款（拍卖ID => 竞拍者 => 代币 => 金额）。
    mapping(uint256 => mapping(address => mapping(address => uint256))) public pendingReturns;

    // ─────────────────────────────────────────────────────────────────────────────
    //  事件
    // ─────────────────────────────────────────────────────────────────────────────

    event AuctionCreated(
        uint256 indexed auctionId,
        address indexed seller,
        address nftContract,
        uint256 tokenId,
        uint256 startPriceUsdCents,
        uint256 endTime
    );

    event BidPlaced(
        uint256 indexed auctionId,
        address indexed bidder,
        address token,
        uint256 amount,
        uint256 usdValue18
    );

    event AuctionEnded(
        uint256 indexed auctionId,
        address indexed winner,
        address token,
        uint256 amount,
        uint256 usdValue18
    );

    event Withdrawal(address indexed user, address indexed token, uint256 amount);

    event TokenFeedUpdated(address indexed token, address indexed feed);

    event EthFeedUpdated(address indexed feed);

    // ─────────────────────────────────────────────────────────────────────────────
    //  错误
    // ─────────────────────────────────────────────────────────────────────────────

    error InvalidFeed();
    error TokenNotSupported(address token);
    error AuctionNotFound(uint256 auctionId);
    error AuctionAlreadyEnded(uint256 auctionId);
    error AuctionStillRunning(uint256 auctionId);
    error BidTooLow(uint256 bidUsd, uint256 highestUsd);
    error NotNFTOwner();
    error NFTNotApproved();
    error ZeroDuration();
    error ZeroStartPrice();
    error StalePriceFeed();
    error NothingToWithdraw();

    // ─────────────────────────────────────────────────────────────────────────────
    //  修饰器
    // ─────────────────────────────────────────────────────────────────────────────

    modifier auctionExists(uint256 auctionId) {
        if (auctionId >= auctionCount) revert AuctionNotFound(auctionId);
        _;
    }

    modifier auctionActive(uint256 auctionId) {
        Auction storage a = auctions[auctionId];
        if (a.ended || block.timestamp >= a.endTime) revert AuctionAlreadyEnded(auctionId);
        _;
    }

    // ─────────────────────────────────────────────────────────────────────────────
    //  初始化函数（代理模式下替代构造函数）
    // ─────────────────────────────────────────────────────────────────────────────

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /**
     * @notice 初始化市场。
     * @param _ethUsdFeed  Chainlink ETH/USD 价格预言机地址。
     * @param _feeBps      平台手续费，以基点计算（例如 250 = 2.5%）。
     * @param _owner       初始拥有者 / 管理员。
     */
    function initialize(
        address _ethUsdFeed,
        uint256 _feeBps,
        address _owner
    ) external initializer {
        if (_ethUsdFeed == address(0)) revert InvalidFeed();
        __Ownable_init(_owner);
        __UUPSUpgradeable_init();
        __ReentrancyGuard_init();
        __Pausable_init();

        ethUsdFeed = AggregatorV3Interface(_ethUsdFeed);
        feeBps = _feeBps;
    }

    // ─────────────────────────────────────────────────────────────────────────────
    //  管理员功能
    // ─────────────────────────────────────────────────────────────────────────────

    /**
     * @notice 注册或更新 ERC20 代币的 Chainlink 价格预言机。
     * @param token  ERC20 代币地址。
     * @param feed   Chainlink <代币>/USD 聚合器 V3 地址。
     */
    function setTokenFeed(address token, address feed) external onlyOwner {
        if (feed == address(0)) revert InvalidFeed();
        tokenFeeds[token] = AggregatorV3Interface(feed);
        emit TokenFeedUpdated(token, feed);
    }

    /**
     * @notice 更新 ETH/USD Chainlink 预言机地址。
     */
    function setEthUsdFeed(address feed) external onlyOwner {
        if (feed == address(0)) revert InvalidFeed();
        ethUsdFeed = AggregatorV3Interface(feed);
        emit EthFeedUpdated(feed);
    }

    /**
     * @notice 更新平台手续费。
     * @param _feeBps 新的手续费，以基点计算（最高 1000 = 10%）。
     */
    function setFeeBps(uint256 _feeBps) external onlyOwner {
        require(_feeBps <= 1000, "Fee too high");
        feeBps = _feeBps;
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    /**
     * @notice 提取累积的平台手续费。
     * @param token  address(0) 表示 ETH，否则为 ERC20 地址。
     * @param to     接收方。
     */
    function withdrawFees(address token, address payable to) external onlyOwner nonReentrant {
        uint256 amount = accumulatedFees[token];
        require(amount > 0, "No fees");
        accumulatedFees[token] = 0;
        _transfer(token, to, amount);
    }

    // ─────────────────────────────────────────────────────────────────────────────
    //  核心拍卖逻辑
    // ─────────────────────────────────────────────────────────────────────────────

    /**
     * @notice 上架 NFT 进行拍卖。
     * @param nftContract       ERC721 合约地址。
     * @param tokenId           要拍卖的代币 ID。
     * @param startPriceUsdCents 最低起拍价，以美元分为单位（例如 100 = $1.00）。
     * @param duration          拍卖持续时间，以秒为单位。
     */
    function createAuction(
        address nftContract,
        uint256 tokenId,
        uint256 startPriceUsdCents,
        uint256 duration
    ) external whenNotPaused returns (uint256 auctionId) {
        if (duration == 0) revert ZeroDuration();
        if (startPriceUsdCents == 0) revert ZeroStartPrice();

        IERC721 nft = IERC721(nftContract);
        if (nft.ownerOf(tokenId) != msg.sender) revert NotNFTOwner();
        if (nft.getApproved(tokenId) != address(this) && !nft.isApprovedForAll(msg.sender, address(this)))
            revert NFTNotApproved();

        // 将 NFT 转入托管
        nft.transferFrom(msg.sender, address(this), tokenId);

        auctionId = auctionCount++;
        Auction storage a = auctions[auctionId];
        a.seller = msg.sender;
        a.nftContract = nftContract;
        a.tokenId = tokenId;
        a.startPrice = startPriceUsdCents;
        a.endTime = block.timestamp + duration;

        emit AuctionCreated(auctionId, msg.sender, nftContract, tokenId, startPriceUsdCents, a.endTime);
    }

    /**
     * @notice 用 ETH 出价（可接收 ETH）。
     * @param auctionId 目标拍卖。
     */
    function bidWithEth(uint256 auctionId)
        external
        payable
        virtual
        whenNotPaused
        nonReentrant
        auctionExists(auctionId)
        auctionActive(auctionId)
    {
        uint256 usdValue = _ethToUsd18(msg.value);
        _processBid(auctionId, address(0), msg.value, usdValue);
    }

    /**
     * @notice 用 ERC20 代币出价。
     * @param auctionId 目标拍卖。
     * @param token     ERC20 代币地址（必须已注册 Chainlink 预言机）。
     * @param amount    代币数量（以代币本身的精度为准）。
     */
    function bidWithToken(
        uint256 auctionId,
        address token,
        uint256 amount
    )
        external
        virtual
        whenNotPaused
        nonReentrant
        auctionExists(auctionId)
        auctionActive(auctionId)
    {
        if (address(tokenFeeds[token]) == address(0)) revert TokenNotSupported(token);
        uint256 usdValue = _tokenToUsd18(token, amount);
        IERC20(token).transferFrom(msg.sender, address(this), amount);
        _processBid(auctionId, token, amount, usdValue);
    }

    /**
     * @notice 结束已完成的拍卖：将 NFT 转给获胜者，收益转给卖家。
     * @param auctionId 目标拍卖。
     */
    function endAuction(uint256 auctionId)
        external
        virtual
        nonReentrant
        auctionExists(auctionId)
    {
        Auction storage a = auctions[auctionId];
        if (a.ended) revert AuctionAlreadyEnded(auctionId);
        if (block.timestamp < a.endTime) revert AuctionStillRunning(auctionId);

        a.ended = true;

        if (a.highestBidder == address(0)) {
            // 无人出价 - 将 NFT 退还给卖家
            IERC721(a.nftContract).transferFrom(address(this), a.seller, a.tokenId);
        } else {
            // 计算并收取平台手续费
            uint256 fee = (a.highestBidAmount * feeBps) / 10_000;
            uint256 sellerProceeds = a.highestBidAmount - fee;
            accumulatedFees[a.highestBidToken] += fee;

            // 将 NFT 转给获胜者
            IERC721(a.nftContract).transferFrom(address(this), a.highestBidder, a.tokenId);

            // 将收益转给卖家
            _transfer(a.highestBidToken, payable(a.seller), sellerProceeds);
        }

        emit AuctionEnded(auctionId, a.highestBidder, a.highestBidToken, a.highestBidAmount, a.highestBidUsd);
    }

    /**
     * @notice 提取因被超价而退回的资金。
     * @param auctionId  要取回资金的拍卖。
     * @param token      address(0) 表示 ETH，否则为 ERC20 地址。
     */
    function withdrawPending(uint256 auctionId, address token) external nonReentrant {
        uint256 amount = pendingReturns[auctionId][msg.sender][token];
        if (amount == 0) revert NothingToWithdraw();
        pendingReturns[auctionId][msg.sender][token] = 0;
        _transfer(token, payable(msg.sender), amount);
        emit Withdrawal(msg.sender, token, amount);
    }

    // ─────────────────────────────────────────────────────────────────────────────
    //  价格预言机辅助函数
    // ─────────────────────────────────────────────────────────────────────────────

    /**
     * @notice 将 wei 金额转换为美元价值，精度为 18 位小数。
     */
    function getEthUsdValue(uint256 weiAmount) external view returns (uint256) {
        return _ethToUsd18(weiAmount);
    }

    /**
     * @notice 将 ERC20 代币金额转换为美元价值，精度为 18 位小数。
     * @param token   ERC20 合约地址（必须已注册预言机）。
     * @param amount  以代币本身精度为准的金额。
     */
    function getTokenUsdValue(address token, uint256 amount) external view returns (uint256) {
        if (address(tokenFeeds[token]) == address(0)) revert TokenNotSupported(token);
        return _tokenToUsd18(token, amount);
    }

    // ─────────────────────────────────────────────────────────────────────────────
    //  内部辅助函数
    // ─────────────────────────────────────────────────────────────────────────────

    function _processBid(
        uint256 auctionId,
        address token,
        uint256 amount,
        uint256 usdValue
    ) internal virtual {
        Auction storage a = auctions[auctionId];

        // 必须超过起拍价（已转换）和当前最高出价
        uint256 startUsd18 = a.startPrice * 1e16; // cents → 18 dec: * 1e16
        uint256 minUsd = a.highestBidUsd > 0 ? a.highestBidUsd : startUsd18;
        if (usdValue <= minUsd) revert BidTooLow(usdValue, minUsd);

        // 退还之前的最高出价
        if (a.highestBidder != address(0)) {
            pendingReturns[auctionId][a.highestBidder][a.highestBidToken] += a.highestBidAmount;
        }

        a.highestBidder = msg.sender;
        a.highestBidUsd = usdValue;
        a.highestBidToken = token;
        a.highestBidAmount = amount;

        emit BidPlaced(auctionId, msg.sender, token, amount, usdValue);
    }

    /**
     * @dev 从 Chainlink 预言机获取最新价格。
     *      数据过期或无效时回滚。
     * @return price  以预言机本身精度为准的价格。
     * @return feedDecimals  预言机使用的小数位数。
     */
    function _getLatestPrice(AggregatorV3Interface feed)
        internal
        view
        returns (int256 price, uint8 feedDecimals)
    {
        (
            uint80 roundId,
            int256 answer,
            ,
            uint256 updatedAt,
            uint80 answeredInRound
        ) = feed.latestRoundData();

        require(answer > 0, "Invalid price");
        require(updatedAt > 0, "Incomplete round");
        require(answeredInRound >= roundId, "Stale price");

        return (answer, feed.decimals());
    }

    /**
     * @dev 使用 ETH/USD Chainlink 预言机将 wei 转换为 USD18。
     *
     *  USD18 = weiAmount * ethPrice / 10^(feedDecimals + 18 - 18)
     *        = weiAmount * ethPrice / 10^feedDecimals
     */
    function _ethToUsd18(uint256 weiAmount) internal view returns (uint256) {
        (int256 ethPrice, uint8 feedDec) = _getLatestPrice(ethUsdFeed);
        // ethPrice 有 `feedDec` 位小数; 我们想要 18 位小数的结果
        // usd18 = weiAmount * ethPrice * 1e18 / 1e18 / 10^feedDec
        //       = weiAmount * ethPrice / 10^feedDec
        return (weiAmount * uint256(ethPrice)) / (10 ** feedDec);
    }

    /**
     * @dev 将代币金额转换为 USD18。
     *
     *  USD18 = tokenAmount * tokenPriceUsd / 10^(tokenDecimals + feedDec - 18)
     */
    function _tokenToUsd18(address token, uint256 amount) internal view returns (uint256) {
        (int256 tokenPrice, uint8 feedDec) = _getLatestPrice(tokenFeeds[token]);
        uint8 tokenDec = IERC20Metadata(token).decimals();

        // 将金额标准化为 18 位小数，然后乘以价格（feedDec 位小数）
        // usd18 = (amount * 10^(18-tokenDec)) * tokenPrice / 10^feedDec
        uint256 normAmount;
        if (tokenDec <= 18) {
            normAmount = amount * (10 ** (18 - tokenDec));
        } else {
            normAmount = amount / (10 ** (tokenDec - 18));
        }
        return (normAmount * uint256(tokenPrice)) / (10 ** feedDec);
    }

    /**
     * @dev 向指定地址转账 ETH 或 ERC20。
     */
    function _transfer(address token, address payable to, uint256 amount) internal {
        if (token == address(0)) {
            (bool ok, ) = to.call{value: amount}("");
            require(ok, "ETH transfer failed");
        } else {
            require(IERC20(token).transfer(to, amount), "ERC20 transfer failed");
        }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    //  UUPS 授权
    // ─────────────────────────────────────────────────────────────────────────────

    /// @dev 只有拥有者有权升级实现合约。
    function _authorizeUpgrade(address newImplementation) internal override onlyOwner {}

    // ─────────────────────────────────────────────────────────────────────────────
    //  接收 / 回退
    // ─────────────────────────────────────────────────────────────────────────────

    receive() external payable {}
}
