/**
 * AuctionMarketV2.test.ts
 * Tests specific to V2 features: anti-snipe extension and reserve price.
 */

import { expect } from "chai";
import { ethers, upgrades } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { AuctionMarketV2, AuctionNFT } from "../typechain-types";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

// ETH/USD price: $2000 → 2000 * 10^8 = 200_000_000_000 (8-dec Chainlink feed)
const ETH_PRICE_USD8 = 200_000_000_000n; // $2000 with 8 decimals

describe("AuctionMarket V2", function () {
  let owner: HardhatEthersSigner;
  let seller: HardhatEthersSigner;
  let bidder1: HardhatEthersSigner;

  let nft: AuctionNFT;
  let market: AuctionMarketV2;

  const DURATION = 3600;
  const EXTENSION_WINDOW = 300; // 5 min
  const START_PRICE_CENTS = 1000n; // $10

  async function createAuction(): Promise<bigint> {
    const tx = await nft.connect(owner).mint(seller.address, "ipfs://token");
    const receipt = await tx.wait();
    const mintEvent = receipt!.logs.find(
      (l) => nft.interface.parseLog(l as any)?.name === "NFTMinted"
    );
    const tokenId: bigint = nft.interface.parseLog(mintEvent as any)!.args.tokenId;

    await nft.connect(seller).approve(await market.getAddress(), tokenId);
    const tx2 = await market
      .connect(seller)
      .createAuction(await nft.getAddress(), tokenId, START_PRICE_CENTS, DURATION);
    const receipt2 = await tx2.wait();
    const event = receipt2!.logs.find(
      (l) => market.interface.parseLog(l as any)?.name === "AuctionCreated"
    );
    return market.interface.parseLog(event as any)!.args.auctionId;
  }

  beforeEach(async function () {
    [owner, seller, bidder1] = await ethers.getSigners();

    const MockFeed = await ethers.getContractFactory("MockV3Aggregator");
    const ethFeed = await MockFeed.deploy(8, ETH_PRICE_USD8, "ETH/USD");

    const NFTFactory = await ethers.getContractFactory("AuctionNFT");
    nft = (await NFTFactory.deploy("ANFT", "ANFT", owner.address)) as unknown as AuctionNFT;

    const MarketV1Factory = await ethers.getContractFactory("AuctionMarket");
    const proxy = await upgrades.deployProxy(
      MarketV1Factory,
      [await ethFeed.getAddress(), 250, owner.address],
      { kind: "uups", initializer: "initialize" }
    );

    const MarketV2Factory = await ethers.getContractFactory("AuctionMarketV2");
    const upgraded = await upgrades.upgradeProxy(await proxy.getAddress(), MarketV2Factory);
    await upgraded.waitForDeployment();
    await (upgraded as any).initializeV2(EXTENSION_WINDOW);

    market = upgraded as unknown as AuctionMarketV2;
  });

  // ── Anti-snipe extension ───────────────────────────────────────────────────

  describe("Anti-snipe extension", function () {
    it("extends auction when bid arrives near deadline", async function () {
      const auctionId = await createAuction();
      const a0 = await market.auctions(auctionId);

      // Jump to just inside the extension window
      await time.increaseTo(Number(a0.endTime) - EXTENSION_WINDOW + 10);

      const bid = ethers.parseEther("0.01"); // $20
      const tx = await market.connect(bidder1).bidWithEth(auctionId, { value: bid });
      const receipt = await tx.wait();

      const extEvent = receipt!.logs.find(
        (l) => market.interface.parseLog(l as any)?.name === "AuctionExtended"
      );
      expect(extEvent).to.not.be.undefined;

      const aAfter = await market.auctions(auctionId);
      expect(aAfter.endTime).to.be.gt(a0.endTime);
    });

    it("does not extend when bid arrives well before deadline", async function () {
      const auctionId = await createAuction();
      const a0 = await market.auctions(auctionId);

      // Bid early – no extension
      const tx = await market
        .connect(bidder1)
        .bidWithEth(auctionId, { value: ethers.parseEther("0.01") });
      const receipt = await tx.wait();

      const extEvent = receipt!.logs.find(
        (l) => market.interface.parseLog(l as any)?.name === "AuctionExtended"
      );
      expect(extEvent).to.be.undefined;

      const aAfter = await market.auctions(auctionId);
      expect(aAfter.endTime).to.equal(a0.endTime);
    });
  });

  // ── Reserve price ──────────────────────────────────────────────────────────

  describe("Reserve price", function () {
    it("allows seller to set reserve price", async function () {
      const auctionId = await createAuction();
      await market.connect(seller).setReservePrice(auctionId, 5000n); // $50
      expect(await market.reservePriceUsd18(auctionId)).to.equal(5000n * BigInt(1e16));
    });

    it("emits ReserveNotMet and returns NFT/funds when reserve not met", async function () {
      const auctionId = await createAuction();
      // Reserve: $50 — bid $20 (0.01 ETH × $2000) – reserve not met
      await market.connect(seller).setReservePrice(auctionId, 5000n);
      await market.connect(bidder1).bidWithEth(auctionId, { value: ethers.parseEther("0.01") });

      await time.increase(DURATION + 1);
      await expect(market.endAuction(auctionId))
        .to.emit(market, "ReserveNotMet");

      // NFT returned to seller
      expect(await nft.ownerOf(0)).to.equal(seller.address);
      // Bidder's ETH available for withdrawal
      expect(
        await market.pendingReturns(auctionId, bidder1.address, ethers.ZeroAddress)
      ).to.be.gt(0n);
    });

    it("completes auction normally when reserve is met", async function () {
      const auctionId = await createAuction();
      // Reserve: $10 — bid $20 ✓
      await market.connect(seller).setReservePrice(auctionId, 1000n);
      await market.connect(bidder1).bidWithEth(auctionId, { value: ethers.parseEther("0.01") });

      await time.increase(DURATION + 1);
      await expect(market.endAuction(auctionId)).to.emit(market, "AuctionEnded");
      expect(await nft.ownerOf(0)).to.equal(bidder1.address);
    });

    it("reverts if non-seller tries to set reserve", async function () {
      const auctionId = await createAuction();
      await expect(
        market.connect(bidder1).setReservePrice(auctionId, 1000n)
      ).to.be.revertedWith("Not seller");
    });
  });

  // ── version() ─────────────────────────────────────────────────────────────

  describe("version()", function () {
    it("returns 2.0.0", async function () {
      expect(await market.version()).to.equal("2.0.0");
    });
  });
});
