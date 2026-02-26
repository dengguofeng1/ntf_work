/**
 * AuctionNFT.test.ts
 * Unit tests for the AuctionNFT (ERC721) contract.
 */

import { expect } from "chai";
import { ethers } from "hardhat";
import { AuctionNFT } from "../typechain-types";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

describe("AuctionNFT", function () {
  let nft: AuctionNFT;
  let owner: HardhatEthersSigner;
  let alice: HardhatEthersSigner;
  let bob: HardhatEthersSigner;

  beforeEach(async function () {
    [owner, alice, bob] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("AuctionNFT");
    nft = (await Factory.deploy("AuctionNFT", "ANFT", owner.address)) as AuctionNFT;
    await nft.waitForDeployment();
  });

  // ── Deployment ─────────────────────────────────────────────────────────────

  describe("Deployment", function () {
    it("sets correct name and symbol", async function () {
      expect(await nft.name()).to.equal("AuctionNFT");
      expect(await nft.symbol()).to.equal("ANFT");
    });

    it("assigns ownership to deployer", async function () {
      expect(await nft.owner()).to.equal(owner.address);
    });

    it("starts with zero minted tokens", async function () {
      expect(await nft.totalMinted()).to.equal(0n);
    });
  });

  // ── Minting ────────────────────────────────────────────────────────────────

  describe("Minting", function () {
    it("allows owner to mint a token", async function () {
      await expect(nft.mint(alice.address, "ipfs://token0"))
        .to.emit(nft, "NFTMinted")
        .withArgs(alice.address, 0n, "ipfs://token0");

      expect(await nft.ownerOf(0)).to.equal(alice.address);
      expect(await nft.tokenURI(0)).to.equal("ipfs://token0");
      expect(await nft.totalMinted()).to.equal(1n);
    });

    it("increments token IDs sequentially", async function () {
      await nft.mint(alice.address, "ipfs://0");
      await nft.mint(bob.address, "ipfs://1");
      await nft.mint(alice.address, "ipfs://2");

      expect(await nft.ownerOf(0)).to.equal(alice.address);
      expect(await nft.ownerOf(1)).to.equal(bob.address);
      expect(await nft.ownerOf(2)).to.equal(alice.address);
      expect(await nft.totalMinted()).to.equal(3n);
    });

    it("reverts when non-owner tries to mint", async function () {
      await expect(
        nft.connect(alice).mint(bob.address, "ipfs://x")
      ).to.be.revertedWithCustomError(nft, "OwnableUnauthorizedAccount");
    });
  });

  // ── Transfers ──────────────────────────────────────────────────────────────

  describe("Transfers", function () {
    beforeEach(async function () {
      await nft.mint(alice.address, "ipfs://0");
    });

    it("allows token owner to transfer", async function () {
      await nft.connect(alice).transferFrom(alice.address, bob.address, 0);
      expect(await nft.ownerOf(0)).to.equal(bob.address);
    });

    it("allows approved address to transfer", async function () {
      await nft.connect(alice).approve(bob.address, 0);
      await nft.connect(bob).transferFrom(alice.address, bob.address, 0);
      expect(await nft.ownerOf(0)).to.equal(bob.address);
    });

    it("reverts on transfer from non-owner / non-approved", async function () {
      await expect(
        nft.connect(bob).transferFrom(alice.address, bob.address, 0)
      ).to.be.revertedWithCustomError(nft, "ERC721InsufficientApproval");
    });
  });

  // ── supportsInterface ──────────────────────────────────────────────────────

  describe("Interface support", function () {
    it("supports ERC721", async function () {
      expect(await nft.supportsInterface("0x80ac58cd")).to.equal(true);
    });

    it("supports ERC721Metadata", async function () {
      expect(await nft.supportsInterface("0x5b5e139f")).to.equal(true);
    });
  });
});
