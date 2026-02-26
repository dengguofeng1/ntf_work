// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";

/**
 * @title SampleAuction
 * @dev 示例拍卖合约，展示基本的 NFT 拍卖功能。
 *      支持用 ERC20 代币出价，使用 Chainlink 预言机获取 ETH/USD 价格。
 */
contract SampleAuction is Initializable, UUPSUpgradeable, OwnableUpgradeable {
    struct Auction {
        address seller;           // 卖家地址
        uint256 nftId;           // NFT 代币 ID
        uint256 highestBid;      // 当前最高出价
        address highestBidder;   // 当前最高出价者
        uint256 endTime;         // 拍卖结束时间
        address prevHighestBidder; // 上一个最高出价者（用于退款）
    }

    mapping(uint256 => Auction) public auctions;  // 拍卖ID => 拍卖信息
    uint256 public auctionCount;                   // 拍卖总数
    IERC20 public paymentToken;                    // 支付代币（ERC20）
    AggregatorV3Interface public ethUsdFeed;       // ETH/USD 价格预言机

    event AuctionCreated(
        uint256 indexed auctionId,
        address indexed seller,
        uint256 nftId,
        uint256 endTime
    );

    event BidPlaced(
        uint256 indexed auctionId,
        address indexed bidder,
        uint256 bidAmount,
        uint256 highestBid
    );

    event AuctionEnded(
        uint256 indexed auctionId,
        address indexed winner,
        uint256 winningBid,
        address indexed seller
    );

    event Refunded(
        uint256 indexed auctionId,
        address indexed bidder,
        uint256 refundAmount
    );

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /**
     * @notice 初始化拍卖合约。
     * @param _paymentToken 支付代币地址（ERC20）。
     * @param _ethUsdFeed   ETH/USD 价格预言机地址。
     * @param _owner        合约拥有者地址。
     */
    function initialize(
        address _paymentToken,
        address _ethUsdFeed,
        address _owner
    ) external initializer {
        __Ownable_init(_owner);
        __UUPSUpgradeable_init();
        
        paymentToken = IERC20(_paymentToken);
        ethUsdFeed = AggregatorV3Interface(_ethUsdFeed);
    }

    function _authorizeUpgrade(address newImplementation) internal override onlyOwner {}

    /**
     * @notice 将 ETH 金额转换为 USD。
     * @param ethAmount ETH 数量（wei）。
     * @return USD 金额。
     */
    function _ethToUsd(uint256 ethAmount) internal view returns (uint256) {
        (, int256 price, , , ) = ethUsdFeed.latestRoundData();
        return (ethAmount * uint256(price)) / 1e8;
    }

    /**
     * @notice 创建一个新的拍卖。
     * @param nftId    NFT 的代币 ID。
     * @param duration 拍卖持续时间（秒）。
     */
    function createAuction(uint256 nftId, uint256 duration) external {
        auctionCount++;
        auctions[auctionCount] = Auction({
            seller: msg.sender,
            nftId: nftId,
            highestBid: 0,
            highestBidder: address(0),
            endTime: block.timestamp + duration,
            prevHighestBidder: address(0)
        });
        
        emit AuctionCreated(auctionCount, msg.sender, nftId, block.timestamp + duration);
    }

    /**
     * @notice 对指定拍卖进行出价。
     * @param auctionId 拍卖 ID。
     * @param bidAmount 出价金额。
     */
    function bid(uint256 auctionId, uint256 bidAmount) external {
        Auction storage a = auctions[auctionId];
        require(block.timestamp < a.endTime, "Auction ended");
        require(bidAmount > a.highestBid, "Bid amount is too low");
        
        address prevBidder = a.highestBidder;
        uint256 prevBid = a.highestBid;
        
        // 如果有之前的最高出价者，退还其资金
        if (a.highestBidder != address(0)) {
            a.prevHighestBidder = a.highestBidder;
            require(paymentToken.transfer(a.prevHighestBidder, a.highestBid), "Refund failed");
            emit Refunded(auctionId, prevBidder, prevBid);
        }
        
        // 从出价者处转移代币
        require(paymentToken.transferFrom(msg.sender, address(this), bidAmount), "Token transfer failed");
        
        a.highestBid = bidAmount;
        a.highestBidder = msg.sender;
        
        emit BidPlaced(auctionId, msg.sender, bidAmount, bidAmount);
    }

    /**
     * @notice 结束拍卖并将资金转给卖家。
     * @param auctionId 拍卖 ID。
     */
    function endAuction(uint256 auctionId) external {
        Auction storage a = auctions[auctionId];
        require(block.timestamp >= a.endTime, "Auction not ended");
        require(a.highestBid > 0, "No bids placed");
        
        address winner = a.highestBidder;
        uint256 winningBid = a.highestBid;
        address seller = a.seller;
        
        // 将资金转给卖家
        require(paymentToken.transfer(a.seller, a.highestBid), "Transfer to seller failed");
        
        emit AuctionEnded(auctionId, winner, winningBid, seller);
    }
}
