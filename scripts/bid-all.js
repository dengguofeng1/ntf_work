const { ethers, network } = require("hardhat");

const NFT_ADDR    = process.env.NFT_ADDR;
const MARKET_ADDR = process.env.MARKET_ADDR;
if (!NFT_ADDR || !MARKET_ADDR) throw new Error("请先部署合约：NFT_ADDR / MARKET_ADDR 未设置");

const rand    = (min, max) => Math.random() * (max - min) + min;
const randInt = (min, max) => Math.floor(rand(min, max));
const sleep   = (ms) => new Promise(r => setTimeout(r, ms));
let   round   = 0;

async function runAuction(signers, nft, market) {
  round++;
  console.log(`\n${"=".repeat(50)}`);
  console.log(`第 ${round} 轮拍卖`);
  console.log("=".repeat(50));

  // 1. 铸造 NFT
  const mintTx = await nft.mint(signers[0].address, `ipfs://QmRound${round}`);
  await mintTx.wait();
  const tokenId = (await nft.totalMinted()) - 1n;
  console.log(`铸造 tokenId=${tokenId}`);

  // 2. 创建拍卖（1小时）
  await nft.approve(MARKET_ADDR, tokenId);
  const createTx  = await market.createAuction(NFT_ADDR, tokenId, 100, 3600);
  const cr        = await createTx.wait();
  const auctionId = market.interface.parseLog(cr.logs[1])?.args.auctionId ?? 0n;
  console.log(`创建拍卖 auctionId=${auctionId}`);

  // 3. 随机出价
  const bidCount  = randInt(5, 10);
  let   minBidEth = 0.001;
  let   elapsed   = 0;

  for (let i = 0; i < bidCount; i++) {
    // 模拟链上时间流逝（随机 3分钟~30分钟）
    const waitSecs = randInt(180, 1800);
    await network.provider.send("evm_increaseTime", [waitSecs]);
    await network.provider.send("evm_mine");
    elapsed += waitSecs;

    // 真实等待（2~6秒），让日志看起来有节奏感
    const realWait = randInt(2000, 6000);
    await sleep(realWait);

    const bidderIdx = randInt(1, 10);
    minBidEth += rand(0.002, 0.02);
    const bidEth = minBidEth.toFixed(4);

    const mins = Math.floor(elapsed / 60);
    const secs = elapsed % 60;
    try {
      const tx = await market.connect(signers[bidderIdx]).bidWithEth(auctionId, {
        value: ethers.parseEther(bidEth),
      });
      await tx.wait();
      console.log(`[拍卖内 ${mins}m${secs}s] 账户${bidderIdx} (${signers[bidderIdx].address.slice(0,10)}...) 出价 ${bidEth} ETH ✓`);
    } catch (e) {
      console.log(`[拍卖内 ${mins}m${secs}s] 账户${bidderIdx} 出价 ${bidEth} ETH 失败`);
    }
  }

  // 4. 从合约读取实际 endTime，推进到结束后
  const auction   = await market.auctions(auctionId);
  const endTime   = Number(auction[4]);
  const block     = await ethers.provider.getBlock("latest");
  const toAdvance = endTime - block.timestamp + 10;
  if (toAdvance > 0) {
    await network.provider.send("evm_increaseTime", [toAdvance]);
    await network.provider.send("evm_mine");
    console.log(`时间推进 ${toAdvance}s，拍卖到期`);
  }

  // 5. 结束拍卖
  await market.endAuction(auctionId);
  const final = await market.auctions(auctionId);
  console.log(`获胜者: ${final[5]}`);
  console.log(`成交价: ${ethers.formatEther(final[8])} ETH`);
}

async function main() {
  const signers = await ethers.getSigners();
  const nft     = await ethers.getContractAt("AuctionNFT",      NFT_ADDR);
  const market  = await ethers.getContractAt("AuctionMarketV2", MARKET_ADDR);

  // 无限循环
  while (true) {
    await runAuction(signers, nft, market);
  }
}

main().catch(console.error);
