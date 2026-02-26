/**
 * AuctionMarket.test.ts
 * Unit tests for AuctionMarket V1 (UUPS proxy, ETH & ERC20 bidding,
 * Chainlink price feed integration, fee collection, pending withdrawals).
 */

import { expect } from "chai";
import { ethers, upgrades } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import {
  AuctionMarket,
  AuctionNFT,
  MockERC20,
  MockV3Aggregator,
} from "../typechain-types";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

// ETH/USD price: $2000.00 → 2000 * 10^8 = 200_000_000_000 (8-dec Chainlink feed)
const ETH_PRICE_USD8 = 200_000_000_000n; // $2000 with 8 decimals

// Token price: $1.00 (8-dec feed)
const TOKEN_PRICE_USD8 = 100_000_000n; // $1

describe("AuctionMarket V1", function () {
  let owner: HardhatEthersSigner;
  let seller: HardhatEthersSigner;
  let bidder1: HardhatEthersSigner;
  let bidder2: HardhatEthersSigner;

  let nft: AuctionNFT;
  let token: MockERC20;
  let ethFeed: MockV3Aggregator;
  let tokenFeed: MockV3Aggregator;
  let market: AuctionMarket;

  // ── Constants ──────────────────────────────────────────────────────────────
  const DURATION = 3600; // 1 hour
  const START_PRICE_CENTS = 1000n; // $10.00

  /**
   * Mint one NFT to seller, approve the market, and create an auction.
   * Returns the auction ID.
   */
  async function createAuction(): Promise<bigint> {
    const mintTx = await nft.connect(owner).mint(seller.address, "ipfs://token");
    const mintReceipt = await mintTx.wait();
    const mintEvent = mintReceipt!.logs.find(
      (l) => nft.interface.parseLog(l as any)?.name === "NFTMinted"
    );
    const tokenId: bigint = nft.interface.parseLog(mintEvent as any)!.args.tokenId;

    await nft.connect(seller).approve(await market.getAddress(), tokenId);
    const tx = await market
      .connect(seller)
      .createAuction(await nft.getAddress(), tokenId, START_PRICE_CENTS, DURATION);
    const receipt = await tx.wait();
    const event = receipt!.logs.find(
      (l) => market.interface.parseLog(l as any)?.name === "AuctionCreated"
    );
    return market.interface.parseLog(event as any)!.args.auctionId;
  }

  // ── Setup ──────────────────────────────────────────────────────────────────
  beforeEach(async function () {
    [owner, seller, bidder1, bidder2] = await ethers.getSigners();

    // Mock feeds
    const MockFeed = await ethers.getContractFactory("MockV3Aggregator");
    ethFeed  = (await MockFeed.deploy(8, ETH_PRICE_USD8,  "ETH/USD"))  as unknown as MockV3Aggregator;
    tokenFeed = (await MockFeed.deploy(8, TOKEN_PRICE_USD8, "TKN/USD")) as unknown as MockV3Aggregator;

    // NFT
    const NFTFactory = await ethers.getContractFactory("AuctionNFT");
    nft = (await NFTFactory.deploy("ANFT", "ANFT", owner.address)) as unknown as AuctionNFT;

    // ERC20 (6 decimals like USDC)
    const ERC20Factory = await ethers.getContractFactory("MockERC20");
    token = (await ERC20Factory.deploy("Mock", "MK", 6)) as unknown as MockERC20;

    // Mint tokens to bidders
    await token.mint(bidder1.address, ethers.parseUnits("10000", 6));
    await token.mint(bidder2.address, ethers.parseUnits("10000", 6));

    // Deploy AuctionMarket via UUPS proxy
    const MarketFactory = await ethers.getContractFactory("AuctionMarket");
    market = (await upgrades.deployProxy(
      MarketFactory,
      [await ethFeed.getAddress(), 250, owner.address],
      { kind: "uups", initializer: "initialize" }
    )) as unknown as AuctionMarket;

    // Register token feed
    await market.connect(owner).setTokenFeed(
      await token.getAddress(), await tokenFeed.getAddress()
    );
  });

  // ── Initialization ─────────────────────────────────────────────────────────

  describe("Initialization", function () {
    it("sets owner correctly", async function () {
      expect(await market.owner()).to.equal(owner.address);
    });

    it("sets fee to 250 bps (2.5%)", async function () {
      expect(await market.feeBps()).to.equal(250n);
    });

    it("sets ETH/USD feed", async function () {
      expect(await market.ethUsdFeed()).to.equal(await ethFeed.getAddress());
    });

    it("cannot be initialized twice", async function () {
      await expect(
        market.initialize(await ethFeed.getAddress(), 250, owner.address)
      ).to.be.revertedWithCustomError(market, "InvalidInitialization");
    });
  });

  // ── Price-feed helpers ─────────────────────────────────────────────────────

  describe("Price conversions", function () {
    it("converts 1 ETH to $2000 (18 dec)", async function () {
      const usd = await market.getEthUsdValue(ethers.parseEther("1"));
      // 1 ETH × $2000 = 2000 * 1e18
      expect(usd).to.equal(ethers.parseUnits("2000", 18));
    });

    it("converts 1 USDC (6 dec) to $1 (18 dec)", async function () {
      const usd = await market.getTokenUsdValue(
        await token.getAddress(),
        ethers.parseUnits("1", 6)
      );
      expect(usd).to.equal(ethers.parseUnits("1", 18));
    });

    it("reverts for token without a feed", async function () {
      const unknown = ethers.Wallet.createRandom().address;
      await expect(
        market.getTokenUsdValue(unknown, 1n)
      ).to.be.revertedWithCustomError(market, "TokenNotSupported");
    });
  });

  // ── Auction creation ───────────────────────────────────────────────────────

  describe("createAuction", function () {
    it("creates an auction and takes the NFT into escrow", async function () {
      const auctionId = await createAuction();
      expect(auctionId).to.equal(0n);

      const a = await market.auctions(0n);
      expect(a.seller).to.equal(seller.address);
      expect(a.nftContract).to.equal(await nft.getAddress());
      expect(a.tokenId).to.equal(0n);
      expect(a.startPrice).to.equal(START_PRICE_CENTS);
      expect(a.ended).to.equal(false);

      expect(await nft.ownerOf(0)).to.equal(await market.getAddress());
    });

    it("emits AuctionCreated", async function () {
      await nft.connect(owner).mint(seller.address, "ipfs://0");
      await nft.connect(seller).approve(await market.getAddress(), 0);

      await expect(
        market.connect(seller).createAuction(await nft.getAddress(), 0, START_PRICE_CENTS, DURATION)
      )
        .to.emit(market, "AuctionCreated")
        .withArgs(0n, seller.address, await nft.getAddress(), 0n, START_PRICE_CENTS, (v: bigint) => v > 0n);
    });

    it("reverts if caller is not NFT owner", async function () {
      await nft.connect(owner).mint(seller.address, "ipfs://0");
      await nft.connect(seller).approve(await market.getAddress(), 0);
      await expect(
        market.connect(bidder1).createAuction(await nft.getAddress(), 0, START_PRICE_CENTS, DURATION)
      ).to.be.revertedWithCustomError(market, "NotNFTOwner");
    });

    it("reverts if NFT is not approved", async function () {
      await nft.connect(owner).mint(seller.address, "ipfs://0");
      await expect(
        market.connect(seller).createAuction(await nft.getAddress(), 0, START_PRICE_CENTS, DURATION)
      ).to.be.revertedWithCustomError(market, "NFTNotApproved");
    });

    it("reverts on zero duration", async function () {
      await nft.connect(owner).mint(seller.address, "ipfs://0");
      await nft.connect(seller).approve(await market.getAddress(), 0);
      await expect(
        market.connect(seller).createAuction(await nft.getAddress(), 0, START_PRICE_CENTS, 0)
      ).to.be.revertedWithCustomError(market, "ZeroDuration");
    });

    it("reverts on zero start price", async function () {
      await nft.connect(owner).mint(seller.address, "ipfs://0");
      await nft.connect(seller).approve(await market.getAddress(), 0);
      await expect(
        market.connect(seller).createAuction(await nft.getAddress(), 0, 0n, DURATION)
      ).to.be.revertedWithCustomError(market, "ZeroStartPrice");
    });
  });

  // ── Bidding with ETH ───────────────────────────────────────────────────────

  describe("bidWithEth", function () {
    let auctionId: bigint;

    beforeEach(async function () {
      auctionId = await createAuction();
    });

    it("accepts a valid ETH bid above start price", async function () {
      // 0.01 ETH × $2000 = $20 > $10 start price ✓
      const bid = ethers.parseEther("0.01");

      await expect(market.connect(bidder1).bidWithEth(auctionId, { value: bid }))
        .to.emit(market, "BidPlaced")
        .withArgs(auctionId, bidder1.address, ethers.ZeroAddress, bid, (v: bigint) => v > 0n);

      const a = await market.auctions(auctionId);
      expect(a.highestBidder).to.equal(bidder1.address);
      expect(a.highestBidAmount).to.equal(bid);
    });

    it("stores previous bid in pendingReturns", async function () {
      const bid1 = ethers.parseEther("0.01"); // $20
      const bid2 = ethers.parseEther("0.02"); // $40

      await market.connect(bidder1).bidWithEth(auctionId, { value: bid1 });
      await market.connect(bidder2).bidWithEth(auctionId, { value: bid2 });

      expect(
        await market.pendingReturns(auctionId, bidder1.address, ethers.ZeroAddress)
      ).to.equal(bid1);
    });

    it("reverts when bid is too low", async function () {
      // 0.001 ETH × $2000 = $2 < $10 start price
      await expect(
        market.connect(bidder1).bidWithEth(auctionId, { value: ethers.parseEther("0.001") })
      ).to.be.revertedWithCustomError(market, "BidTooLow");
    });

    it("reverts after auction ends", async function () {
      await time.increase(DURATION + 1);
      await expect(
        market.connect(bidder1).bidWithEth(auctionId, { value: ethers.parseEther("1") })
      ).to.be.revertedWithCustomError(market, "AuctionAlreadyEnded");
    });
  });

  // ── Bidding with ERC20 ─────────────────────────────────────────────────────

  describe("bidWithToken", function () {
    let auctionId: bigint;
    const TOKEN_AMOUNT = ethers.parseUnits("20", 6); // 20 USDC = $20 > $10 start price

    beforeEach(async function () {
      auctionId = await createAuction();
      await token.connect(bidder1).approve(await market.getAddress(), TOKEN_AMOUNT * 10n);
      await token.connect(bidder2).approve(await market.getAddress(), TOKEN_AMOUNT * 10n);
    });

    it("accepts a valid ERC20 bid", async function () {
      await expect(
        market.connect(bidder1).bidWithToken(auctionId, await token.getAddress(), TOKEN_AMOUNT)
      )
        .to.emit(market, "BidPlaced")
        .withArgs(auctionId, bidder1.address, await token.getAddress(), TOKEN_AMOUNT, (v: bigint) => v > 0n);

      const a = await market.auctions(auctionId);
      expect(a.highestBidder).to.equal(bidder1.address);
      expect(a.highestBidToken).to.equal(await token.getAddress());
    });

    it("stores previous token bid in pendingReturns", async function () {
      await market.connect(bidder1).bidWithToken(auctionId, await token.getAddress(), TOKEN_AMOUNT);
      await market.connect(bidder2).bidWithToken(auctionId, await token.getAddress(), TOKEN_AMOUNT * 2n);

      expect(
        await market.pendingReturns(auctionId, bidder1.address, await token.getAddress())
      ).to.equal(TOKEN_AMOUNT);
    });

    it("reverts for unsupported token", async function () {
      const randomToken = ethers.Wallet.createRandom().address;
      await expect(
        market.connect(bidder1).bidWithToken(auctionId, randomToken, 100n)
      ).to.be.revertedWithCustomError(market, "TokenNotSupported");
    });
  });

  // ── Ending an auction ──────────────────────────────────────────────────────

  describe("endAuction", function () {
    let auctionId: bigint;

    beforeEach(async function () {
      auctionId = await createAuction();
    });

    it("transfers NFT to highest bidder and funds to seller", async function () {
      const bid = ethers.parseEther("0.01"); // $20
      await market.connect(bidder1).bidWithEth(auctionId, { value: bid });

      const sellerBalBefore = await ethers.provider.getBalance(seller.address);
      await time.increase(DURATION + 1);
      await market.endAuction(auctionId);

      expect(await nft.ownerOf(0)).to.equal(bidder1.address);

      const sellerBalAfter = await ethers.provider.getBalance(seller.address);
      const fee = (bid * 250n) / 10_000n;
      expect(sellerBalAfter - sellerBalBefore).to.equal(bid - fee);
    });

    it("accumulates the platform fee", async function () {
      const bid = ethers.parseEther("0.01");
      await market.connect(bidder1).bidWithEth(auctionId, { value: bid });
      await time.increase(DURATION + 1);
      await market.endAuction(auctionId);

      const fee = (bid * 250n) / 10_000n;
      expect(await market.accumulatedFees(ethers.ZeroAddress)).to.equal(fee);
    });

    it("returns NFT to seller when there are no bids", async function () {
      await time.increase(DURATION + 1);
      await market.endAuction(auctionId);
      expect(await nft.ownerOf(0)).to.equal(seller.address);
    });

    it("reverts if auction is still running", async function () {
      await expect(market.endAuction(auctionId)).to.be.revertedWithCustomError(
        market, "AuctionStillRunning"
      );
    });

    it("reverts if auction already ended", async function () {
      await time.increase(DURATION + 1);
      await market.endAuction(auctionId);
      await expect(market.endAuction(auctionId)).to.be.revertedWithCustomError(
        market, "AuctionAlreadyEnded"
      );
    });

    it("emits AuctionEnded", async function () {
      const bid = ethers.parseEther("0.01");
      await market.connect(bidder1).bidWithEth(auctionId, { value: bid });
      await time.increase(DURATION + 1);
      await expect(market.endAuction(auctionId)).to.emit(market, "AuctionEnded");
    });
  });

  // ── Pending withdrawal ─────────────────────────────────────────────────────

  describe("withdrawPending", function () {
    it("allows outbid bidder to withdraw ETH", async function () {
      const auctionId = await createAuction();
      const bid1 = ethers.parseEther("0.01");
      const bid2 = ethers.parseEther("0.02");

      await market.connect(bidder1).bidWithEth(auctionId, { value: bid1 });
      await market.connect(bidder2).bidWithEth(auctionId, { value: bid2 });

      const balBefore = await ethers.provider.getBalance(bidder1.address);
      const tx = await market.connect(bidder1).withdrawPending(auctionId, ethers.ZeroAddress);
      const receipt = await tx.wait();
      const gas = receipt!.gasUsed * receipt!.gasPrice;
      const balAfter = await ethers.provider.getBalance(bidder1.address);

      expect(balAfter - balBefore + gas).to.equal(bid1);
    });

    it("reverts if nothing to withdraw", async function () {
      const auctionId = await createAuction();
      await expect(
        market.connect(bidder1).withdrawPending(auctionId, ethers.ZeroAddress)
      ).to.be.revertedWithCustomError(market, "NothingToWithdraw");
    });
  });

  // ── Admin functions ────────────────────────────────────────────────────────

  describe("Admin", function () {
    it("allows owner to update fee", async function () {
      await market.connect(owner).setFeeBps(500n);
      expect(await market.feeBps()).to.equal(500n);
    });

    it("reverts if fee > 10%", async function () {
      await expect(market.connect(owner).setFeeBps(1001n)).to.be.revertedWith("Fee too high");
    });

    it("allows owner to pause and unpause", async function () {
      await market.connect(owner).pause();
      await nft.connect(owner).mint(seller.address, "ipfs://p");
      await nft.connect(seller).approve(await market.getAddress(), 0);
      await expect(
        market.connect(seller).createAuction(await nft.getAddress(), 0, 100n, DURATION)
      ).to.be.revertedWithCustomError(market, "EnforcedPause");

      await market.connect(owner).unpause();
      await expect(
        market.connect(seller).createAuction(await nft.getAddress(), 0, 100n, DURATION)
      ).to.not.be.reverted;
    });

    it("allows owner to withdraw accumulated fees (ETH)", async function () {
      const auctionId = await createAuction();
      const bid = ethers.parseEther("0.01");
      await market.connect(bidder1).bidWithEth(auctionId, { value: bid });
      await time.increase(DURATION + 1);
      await market.endAuction(auctionId);

      const fee = (bid * 250n) / 10_000n;
      const balBefore = await ethers.provider.getBalance(owner.address);
      await market.connect(owner).withdrawFees(ethers.ZeroAddress, owner.address);
      const balAfter = await ethers.provider.getBalance(owner.address);
      expect(balAfter - balBefore).to.be.closeTo(fee, ethers.parseEther("0.001"));
    });
  });

  // ── UUPS upgrade ───────────────────────────────────────────────────────────

  describe("UUPS upgrade", function () {
    it("only owner can upgrade", async function () {
      const MarketV2 = await ethers.getContractFactory("AuctionMarketV2");
      await expect(
        upgrades.upgradeProxy(await market.getAddress(), MarketV2.connect(bidder1))
      ).to.be.reverted;
    });

    it("owner can upgrade to V2", async function () {
      const proxyAddr = await market.getAddress();
      const MarketV2 = await ethers.getContractFactory("AuctionMarketV2");
      const upgraded = await upgrades.upgradeProxy(proxyAddr, MarketV2);
      await upgraded.waitForDeployment();

      await (upgraded as any).initializeV2(300);

      expect(await (upgraded as any).version()).to.equal("2.0.0");
      expect(await (upgraded as any).extensionWindow()).to.equal(300n);
    });

    it("preserves state after upgrade", async function () {
      const proxyAddr = await market.getAddress();
      const auctionId = await createAuction();
      const bid = ethers.parseEther("0.01");
      await market.connect(bidder1).bidWithEth(auctionId, { value: bid });

      const MarketV2 = await ethers.getContractFactory("AuctionMarketV2");
      const upgraded = await upgrades.upgradeProxy(proxyAddr, MarketV2);
      await upgraded.waitForDeployment();

      const a = await (upgraded as any).auctions(auctionId);
      expect(a.highestBidder).to.equal(bidder1.address);
      expect(a.highestBidAmount).to.equal(bid);
    });
  });
});
