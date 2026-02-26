/**
 * deploy.ts
 *
 * Deploys the full NFT Auction Marketplace to either a local Hardhat node
 * or a live testnet (e.g. Sepolia).
 *
 * Usage:
 *   npx hardhat run scripts/deploy.ts --network localhost
 *   npx hardhat run scripts/deploy.ts --network sepolia
 */

import { ethers, upgrades } from "hardhat";
import * as fs from "fs";

// ── Chainlink Sepolia feed addresses ──────────────────────────────────────────
// https://docs.chain.link/data-feeds/price-feeds/addresses?network=ethereum&page=1
const SEPOLIA_ETH_USD_FEED = "0x694AA1769357215DE4FAC081bf1f309aDC325306";
const SEPOLIA_LINK_USD_FEED = "0xc59E3633BAAC79493d908e63626716e204A45EdF";
// LINK token on Sepolia (for demo ERC20 bidding)
const SEPOLIA_LINK_TOKEN   = "0x779877A7B0D9E8603169DdbD7836e478b4624789";

async function main() {
  const [deployer] = await ethers.getSigners();
  const network = await ethers.provider.getNetwork();
  const isLocal = network.chainId === 31337n;

  console.log("=".repeat(60));
  console.log("Deploying NFT Auction Marketplace");
  console.log("Network  :", network.name, `(chainId=${network.chainId})`);
  console.log("Deployer :", deployer.address);
  console.log("Balance  :", ethers.formatEther(await ethers.provider.getBalance(deployer.address)), "ETH");
  console.log("=".repeat(60));

  // ── Step 1: Determine feed & token addresses ──────────────────────────────

  let ethUsdFeedAddress: string;
  let erc20TokenAddress: string;
  let erc20FeedAddress: string;

  if (isLocal) {
    console.log("\n[1/5] Deploying mock contracts for local network...");

    // Mock ETH/USD feed: $2000 with 8 decimals
    const MockFeed = await ethers.getContractFactory("MockV3Aggregator");
    const ethFeed = await MockFeed.deploy(8, 200000000000n, "ETH/USD");
    await ethFeed.waitForDeployment();
    ethUsdFeedAddress = await ethFeed.getAddress();
    console.log("  MockV3Aggregator (ETH/USD) :", ethUsdFeedAddress);

    // Mock ERC20 token (6 decimals like USDC)
    const MockERC20 = await ethers.getContractFactory("MockERC20");
    const mockToken = await MockERC20.deploy("Mock USDC", "mUSDC", 6);
    await mockToken.waitForDeployment();
    erc20TokenAddress = await mockToken.getAddress();
    console.log("  MockERC20 (mUSDC)          :", erc20TokenAddress);

    // Mock token/USD feed: $1 per mUSDC
    const tokenFeed = await MockFeed.deploy(8, 100000000n, "mUSDC/USD");
    await tokenFeed.waitForDeployment();
    erc20FeedAddress = await tokenFeed.getAddress();
    console.log("  MockV3Aggregator (mUSDC/USD):", erc20FeedAddress);
  } else {
    console.log("\n[1/5] Using live Sepolia Chainlink feeds...");
    ethUsdFeedAddress = SEPOLIA_ETH_USD_FEED;
    erc20TokenAddress = SEPOLIA_LINK_TOKEN;
    erc20FeedAddress  = SEPOLIA_LINK_USD_FEED;
    console.log("  ETH/USD feed :", ethUsdFeedAddress);
    console.log("  LINK token   :", erc20TokenAddress);
    console.log("  LINK/USD feed:", erc20FeedAddress);
  }

  // ── Step 2: Deploy AuctionNFT ─────────────────────────────────────────────

  console.log("\n[2/5] Deploying AuctionNFT...");
  const AuctionNFT = await ethers.getContractFactory("AuctionNFT");
  const nft = await AuctionNFT.deploy("AuctionNFT", "ANFT", deployer.address);
  await nft.waitForDeployment();
  const nftAddress = await nft.getAddress();
  console.log("  AuctionNFT :", nftAddress);

  // ── Step 3: Deploy AuctionMarket (V1) behind UUPS proxy ──────────────────

  console.log("\n[3/5] Deploying AuctionMarket V1 via UUPS proxy...");
  const AuctionMarket = await ethers.getContractFactory("AuctionMarket");

  // feeBps = 250 (2.5 %)
  const proxy = await upgrades.deployProxy(
    AuctionMarket,
    [ethUsdFeedAddress, 250, deployer.address],
    { kind: "uups", initializer: "initialize" }
  );
  await proxy.waitForDeployment();
  const proxyAddress = await proxy.getAddress();

  const implAddress = await upgrades.erc1967.getImplementationAddress(proxyAddress);
  console.log("  Proxy (AuctionMarket V1) :", proxyAddress);
  console.log("  Implementation V1        :", implAddress);

  // ── Step 4: Register ERC20 feed in the marketplace ───────────────────────

  console.log("\n[4/5] Registering ERC20 token feed...");
  const market = AuctionMarket.attach(proxyAddress) as any;
  const tx = await market.setTokenFeed(erc20TokenAddress, erc20FeedAddress);
  await tx.wait();
  console.log(`  Registered feed for ${erc20TokenAddress}`);

  // ── Step 5: Upgrade to AuctionMarket V2 ──────────────────────────────────

  console.log("\n[5/5] Upgrading to AuctionMarket V2...");
  const AuctionMarketV2 = await ethers.getContractFactory("AuctionMarketV2");
  const upgraded = await upgrades.upgradeProxy(proxyAddress, AuctionMarketV2);
  await upgraded.waitForDeployment();

  const implV2Address = await upgrades.erc1967.getImplementationAddress(proxyAddress);
  console.log("  Proxy (same address)     :", proxyAddress);
  console.log("  Implementation V2        :", implV2Address);

  // Call V2 re-initializer (5 min extension window)
  const marketV2 = AuctionMarketV2.attach(proxyAddress) as any;
  const txV2 = await marketV2.initializeV2(300); // 300 seconds
  await txV2.wait();
  console.log("  V2 re-initializer called (extensionWindow=300s)");

  // ── Summary ───────────────────────────────────────────────────────────────

  console.log("\n" + "=".repeat(60));
  console.log("Deployment complete!");
  console.log("  AuctionNFT             :", nftAddress);
  console.log("  AuctionMarket (proxy)  :", proxyAddress);
  console.log("  Implementation V1      :", implAddress);
  console.log("  Implementation V2      :", implV2Address);
  if (isLocal) {
    console.log("  MockERC20 (mUSDC)      :", erc20TokenAddress);
  }
  console.log("=".repeat(60));

  // 自动更新 .env 文件中的合约地址
  const envPath = `${__dirname}/../.env`;
  let envContent = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";

  const setEnv = (key: string, value: string) => {
    const regex = new RegExp(`^${key}=.*$`, "m");
    envContent = regex.test(envContent)
      ? envContent.replace(regex, `${key}=${value}`)
      : envContent + `\n${key}=${value}`;
  };

  setEnv("NFT_ADDR", nftAddress);
  setEnv("MARKET_ADDR", proxyAddress);
  if (isLocal) setEnv("ERC20_ADDR", erc20TokenAddress);

  fs.writeFileSync(envPath, envContent.trim() + "\n");
  console.log("\n.env 已更新：NFT_ADDR, MARKET_ADDR, ERC20_ADDR");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
