/**
 * upgrade-v3.ts
 *
 * 将 AuctionMarket 从 V2 升级到 V3。
 * Proxy 地址不变，只替换实现合约。
 *
 * Usage:
 *   npx hardhat run scripts/upgrade-v3.ts --network localhost
 *   npx hardhat run scripts/upgrade-v3.ts --network sepolia
 */

import { ethers, upgrades } from "hardhat";
import * as dotenv from "dotenv";
import * as fs from "fs";
dotenv.config();

async function main() {
  const [deployer] = await ethers.getSigners();
  const proxyAddress = process.env.MARKET_ADDR;

  if (!proxyAddress) throw new Error("MARKET_ADDR 未设置，请先部署合约");

  console.log("=".repeat(60));
  console.log("升级 AuctionMarket V2 → V3");
  console.log("Deployer :", deployer.address);
  console.log("Proxy    :", proxyAddress);
  console.log("=".repeat(60));

  // ── 1. 升级代理 ────────────────────────────────────────────────────────────
  console.log("\n[1/3] 升级实现合约...");
  const V3 = await ethers.getContractFactory("AuctionMarketV3");
  const upgraded = await upgrades.upgradeProxy(proxyAddress, V3);
  await upgraded.waitForDeployment();

  const implV3 = await upgrades.erc1967.getImplementationAddress(proxyAddress);
  console.log("  Implementation V3 :", implV3);

  // ── 2. 调用 V3 初始化（最小出价增幅 $1.00 = 100 美分）────────────────────
  console.log("\n[2/3] 调用 initializeV3...");
  const market = V3.attach(proxyAddress) as any;
  const tx = await market.initializeV3(100); // 100 cents = $1
  await tx.wait();
  console.log("  minBidIncrement 设置为 $1.00");

  // ── 3. 验证 ────────────────────────────────────────────────────────────────
  console.log("\n[3/3] 验证升级结果...");
  const ver            = await market.version();
  const minIncrement   = await market.minBidIncrement();
  const extensionWin   = await market.extensionWindow();
  console.log("  version()         :", ver);
  console.log("  minBidIncrement   :", ethers.formatUnits(minIncrement, 18), "USD");
  console.log("  extensionWindow   :", extensionWin.toString(), "秒（V2 数据保留）");

  // ── 更新 .env ──────────────────────────────────────────────────────────────
  const envPath = `${__dirname}/../.env`;
  let env = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
  const setEnv = (key: string, val: string) => {
    const re = new RegExp(`^${key}=.*$`, "m");
    env = re.test(env) ? env.replace(re, `${key}=${val}`) : env + `\n${key}=${val}`;
  };
  setEnv("MARKET_IMPL_V3", implV3);
  fs.writeFileSync(envPath, env.trim() + "\n");

  console.log("\n" + "=".repeat(60));
  console.log("升级完成！");
  console.log("  Proxy（地址不变）:", proxyAddress);
  console.log("  Implementation V3:", implV3);
  console.log("=".repeat(60));
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
