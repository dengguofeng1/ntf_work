/**
 * Integration.test.ts
 * End-to-end scenario tests:
 *  1. Full ETH auction lifecycle
 *  2. Full ERC20 auction lifecycle
 *  3. Mixed-currency bidding (ETH vs ERC20 compared in USD)
 *  4. Upgrade then complete in-flight auction
 */

import { expect } from "chai";
import { ethers, upgrades } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { AuctionMarket, AuctionNFT, MockERC20 } from "../typechain-types";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

// ETH/USD price: $2000 → 2000 * 10^8 = 200_000_000_000 (8-dec Chainlink feed)
const ETH_PRICE_USD8 = 200_000_000_000n; // $2000 with 8 decimals
const TOKEN_PRICE_USD8 = 100_000_000n;   // $1.00 (8-dec feed)

describe("Integration", function () {
  let owner: HardhatEthersSigner;
  let seller: HardhatEthersSigner;
  let alice: HardhatEthersSigner;
  let bob: HardhatEthersSigner;

  let nft: AuctionNFT;
  let usdc: MockERC20;
  let market: AuctionMarket;

  const DURATION = 3600; // 1 hr

  /**
   * Mint an NFT and approve the market to transfer it.
   * Returns the actual minted tokenId.
   */
  async function mintNFTAndApprove(to: HardhatEthersSigner): Promise<bigint> {
    const tx = await nft.connect(owner).mint(to.address, "ipfs://token");
    const receipt = await tx.wait();
    const mintEvent = receipt!.logs.find(
      (l) => nft.interface.parseLog(l as any)?.name === "NFTMinted"
    );
    const tokenId: bigint = nft.interface.parseLog(mintEvent as any)!.args.tokenId;
    await nft.connect(to).approve(await market.getAddress(), tokenId);
    return tokenId;
  }

  beforeEach(async function () {
    [owner, seller, alice, bob] = await ethers.getSigners();

    const MockFeed = await ethers.getContractFactory("MockV3Aggregator");
    const ethFeed  = await MockFeed.deploy(8, ETH_PRICE_USD8,  "ETH/USD");
    const usdcFeed = await MockFeed.deploy(8, TOKEN_PRICE_USD8, "USDC/USD");

    const NFTFactory = await ethers.getContractFactory("AuctionNFT");
    nft = (await NFTFactory.deploy("AuctionNFT", "ANFT", owner.address)) as unknown as AuctionNFT;

    const ERC20Factory = await ethers.getContractFactory("MockERC20");
    usdc = (await ERC20Factory.deploy("Mock USDC", "mUSDC", 6)) as unknown as MockERC20;
    await usdc.mint(alice.address, ethers.parseUnits("50000", 6));
    await usdc.mint(bob.address,   ethers.parseUnits("50000", 6));

    const MarketFactory = await ethers.getContractFactory("AuctionMarket");
    market = (await upgrades.deployProxy(
      MarketFactory,
      [await ethFeed.getAddress(), 250, owner.address],
      { kind: "uups", initializer: "initialize" }
    )) as unknown as AuctionMarket;
    await market.connect(owner).setTokenFeed(await usdc.getAddress(), await usdcFeed.getAddress());
  });

  // ──────────────────────────────────────────────────────────────────────────

  describe("Scenario 1: Full ETH auction lifecycle", function () {
    it("creates, bids, ends and distributes correctly", async function () {
      // 1. Seller lists NFT
      const tokenId = await mintNFTAndApprove(seller);
      const tx = await market.connect(seller).createAuction(
        await nft.getAddress(), tokenId, 500n, DURATION // $5 starting price
      );
      await tx.wait();
      const auctionId = 0n;
      expect(await nft.ownerOf(tokenId)).to.equal(await market.getAddress());

      // 2. Alice bids $20 (0.01 ETH × $2000)
      const bidAlice = ethers.parseEther("0.01");
      await market.connect(alice).bidWithEth(auctionId, { value: bidAlice });

      // 3. Bob out-bids to $40 (0.02 ETH)
      const bidBob = ethers.parseEther("0.02");
      await market.connect(bob).bidWithEth(auctionId, { value: bidBob });
      expect(
        await market.pendingReturns(auctionId, alice.address, ethers.ZeroAddress)
      ).to.equal(bidAlice);

      // 4. Auction ends → Bob wins
      await time.increase(DURATION + 1);
      const sellerBalBefore = await ethers.provider.getBalance(seller.address);
      await market.endAuction(auctionId);

      expect(await nft.ownerOf(tokenId)).to.equal(bob.address);
      const fee = (bidBob * 250n) / 10_000n;
      const sellerBalAfter = await ethers.provider.getBalance(seller.address);
      expect(sellerBalAfter - sellerBalBefore).to.equal(bidBob - fee);

      // 5. Alice withdraws her refund
      const aliceBalBefore = await ethers.provider.getBalance(alice.address);
      const wTx = await market.connect(alice).withdrawPending(auctionId, ethers.ZeroAddress);
      const wReceipt = await wTx.wait();
      const wGas = wReceipt!.gasUsed * wReceipt!.gasPrice;
      const aliceBalAfter = await ethers.provider.getBalance(alice.address);
      expect(aliceBalAfter - aliceBalBefore + wGas).to.equal(bidAlice);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────

  describe("Scenario 2: Full ERC20 auction lifecycle", function () {
    it("completes USDC auction correctly", async function () {
      const tokenId = await mintNFTAndApprove(seller);
      await market.connect(seller).createAuction(
        await nft.getAddress(), tokenId, 500n, DURATION
      );
      const auctionId = 0n;

      // Alice bids 30 USDC ($30)
      const bidAlice = ethers.parseUnits("30", 6);
      await usdc.connect(alice).approve(await market.getAddress(), bidAlice);
      await market.connect(alice).bidWithToken(auctionId, await usdc.getAddress(), bidAlice);

      // Bob bids 60 USDC ($60)
      const bidBob = ethers.parseUnits("60", 6);
      await usdc.connect(bob).approve(await market.getAddress(), bidBob);
      await market.connect(bob).bidWithToken(auctionId, await usdc.getAddress(), bidBob);

      await time.increase(DURATION + 1);
      const sellerUsdcBefore = await usdc.balanceOf(seller.address);
      await market.endAuction(auctionId);

      // Bob owns NFT
      expect(await nft.ownerOf(tokenId)).to.equal(bob.address);
      // Seller received USDC minus fee
      const fee = (bidBob * 250n) / 10_000n;
      const sellerUsdcAfter = await usdc.balanceOf(seller.address);
      expect(sellerUsdcAfter - sellerUsdcBefore).to.equal(bidBob - fee);

      // Alice withdraws her USDC
      await market.connect(alice).withdrawPending(auctionId, await usdc.getAddress());
      expect(await usdc.balanceOf(alice.address)).to.equal(ethers.parseUnits("50000", 6));
    });
  });

  // ──────────────────────────────────────────────────────────────────────────

  describe("Scenario 3: Mixed ETH and ERC20 bidding", function () {
    it("compares bids across currencies in USD and picks winner", async function () {
      const tokenId = await mintNFTAndApprove(seller);
      await market.connect(seller).createAuction(
        await nft.getAddress(), tokenId, 500n, DURATION
      );
      const auctionId = 0n;

      // Alice bids 25 USDC = $25
      const bidAliceUSDC = ethers.parseUnits("25", 6);
      await usdc.connect(alice).approve(await market.getAddress(), bidAliceUSDC);
      await market.connect(alice).bidWithToken(auctionId, await usdc.getAddress(), bidAliceUSDC);

      // Bob bids 0.02 ETH = $40 — higher in USD
      await market.connect(bob).bidWithEth(auctionId, { value: ethers.parseEther("0.02") });

      const a = await market.auctions(auctionId);
      expect(a.highestBidder).to.equal(bob.address);
      expect(a.highestBidToken).to.equal(ethers.ZeroAddress);

      await time.increase(DURATION + 1);
      await market.endAuction(auctionId);
      expect(await nft.ownerOf(tokenId)).to.equal(bob.address);

      // Alice pending USDC refund
      expect(
        await market.pendingReturns(auctionId, alice.address, await usdc.getAddress())
      ).to.equal(bidAliceUSDC);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────

  describe("Scenario 4: Upgrade V1 → V2 with in-flight auction", function () {
    it("preserves in-flight auction state and completes after upgrade", async function () {
      const tokenId = await mintNFTAndApprove(seller);
      await market.connect(seller).createAuction(
        await nft.getAddress(), tokenId, 500n, DURATION
      );
      const auctionId = 0n;
      await market.connect(alice).bidWithEth(auctionId, { value: ethers.parseEther("0.01") }); // $20

      // ── Upgrade to V2 ──
      const proxyAddr = await market.getAddress();
      const MarketV2Factory = await ethers.getContractFactory("AuctionMarketV2");
      const upgraded = await upgrades.upgradeProxy(proxyAddr, MarketV2Factory);
      await upgraded.waitForDeployment();
      await (upgraded as any).initializeV2(300);

      // State preserved
      const a = await (upgraded as any).auctions(auctionId);
      expect(a.highestBidder).to.equal(alice.address);

      // Bob out-bids on V2 (anti-snipe now active)
      const bidBob = ethers.parseEther("0.05"); // $100
      await (upgraded as any).connect(bob).bidWithEth(auctionId, { value: bidBob });

      await time.increase(DURATION + 1);
      await (upgraded as any).endAuction(auctionId);
      expect(await nft.ownerOf(tokenId)).to.equal(bob.address);
    });
  });
});
