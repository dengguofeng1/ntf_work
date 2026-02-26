# NFT 拍卖市场完整使用教程

---

## 一、环境启动

每次开发需要启动4个终端：

**终端1 - 本地链**
```bash
cd /home/code/work_nft
npx hardhat node
```

**终端2 - 部署合约**
```bash
cd /home/code/work_nft
npx hardhat run scripts/deploy.ts --network localhost
# 部署完自动更新 .env
```

**终端3 - 后端服务**
```bash
cd /home/code/work_nft/blockchain-scanner
go run mian.go
```

**终端4 - 模拟数据（可选）**
```bash
cd /home/code/work_nft
npx hardhat run scripts/bid-all.js --network localhost
```

---

## 二、合约版本说明

| 版本 | 新增功能 | 升级脚本 |
|------|---------|---------|
| V1 | ETH/ERC20 出价、手续费 | `deploy.ts` |
| V2 | 防狙击延长、保留价 | `deploy.ts` 自动升级 |
| V3 | 最小出价增幅 | `upgrade-v3.ts` |

升级到 V3：
```bash
npx hardhat run scripts/upgrade-v3.ts --network localhost
```

---

## 三、Hardhat Console 交互

```bash
npx hardhat console --network localhost
```

**初始化变量**
```javascript
const [deployer, user1, user2] = await ethers.getSigners()
const nft    = await ethers.getContractAt("AuctionNFT",      process.env.NFT_ADDR)
const market = await ethers.getContractAt("AuctionMarketV3", process.env.MARKET_ADDR)
```

**铸造 NFT**
```javascript
await nft.mint(deployer.address, "ipfs://QmYourMetadata")
const tokenId = (await nft.totalMinted()) - 1n
console.log("tokenId:", tokenId)
```

**创建拍卖**
```javascript
await nft.approve(process.env.MARKET_ADDR, tokenId)
await market.createAuction(
  process.env.NFT_ADDR,
  tokenId,
  100,    // 起拍价 $1.00（100美分）
  3600    // 持续1小时
)
const auctionId = (await market.auctionCount()) - 1n
```

**出价**
```javascript
// ETH 出价
await market.connect(user1).bidWithEth(auctionId, {
  value: ethers.parseEther("0.01")  // 0.01 ETH ≈ $20
})

// 查看当前最高出价
const a = await market.auctions(auctionId)
console.log("最高出价者:", a[5])
console.log("出价金额:", ethers.formatEther(a[8]), "ETH")
```

**结束拍卖（需等时间到期）**
```javascript
// 本地测试：快进时间
await network.provider.send("evm_increaseTime", [3600])
await network.provider.send("evm_mine")

await market.endAuction(auctionId)
```

**查询版本和配置**
```javascript
await market.version()           // "3.0.0"
await market.feeBps()            // 250 = 2.5%
await market.extensionWindow()   // 300 = 5分钟防狙击
await market.minBidIncrement()   // V3 最小增幅
```

---

## 四、后端 API 接口

```bash
BASE=http://localhost:8080/api
```

**事件查询**
```bash
# 所有事件
curl -s $BASE/events | jq '{count}'

# 按类型过滤
curl -s "$BASE/events?type=BidPlaced"    | jq '.data[0]'
curl -s "$BASE/events?type=AuctionEnded" | jq '.data[0]'

# 某场拍卖的竞价过程
curl -s $BASE/events/auction/0 | jq '.data[] | {type: .EventType, amount: .Amount}'
```

**NFT 历史**
```bash
# tokenId=0 的完整历史（铸造→拍卖→成交）
curl -s $BASE/nft/0/history | jq '{holder: .current_holder, events: .event_count}'

# 详细历史
curl -s $BASE/nft/0/history | jq '.history[] | {type: .EventType, block: .BlockNumber}'
```

**用户记录**
```bash
# 某地址的出价记录和胜率
curl -s $BASE/user/0x70997970C51812dc3A010C7d01b50e0d17dc79C8/bids \
  | jq '{bids: .total_bids, won: .auctions_won}'
```

---

## 五、Amount 单位换算

后端返回的 `Amount` 是 **wei**（ETH 最小单位）：

```bash
# wei → ETH（除以 10^18）
echo "10000000000000000" | awk '{printf "%.4f ETH\n", $1/1e18}'
```

或用 jq：
```bash
curl -s "$BASE/events?type=BidPlaced" | \
  jq '.data[0] | .Amount | tonumber / 1e18 | tostring + " ETH"'
```

---

## 六、节点重启后

Hardhat node 重启后，服务会**自动检测并清库重扫**，只需重新部署合约：

```bash
# 1. 重新部署（自动更新 .env）
npx hardhat run scripts/deploy.ts --network localhost

# 2. 升级到 V3（如需要）
npx hardhat run scripts/upgrade-v3.ts --network localhost

# 3. 重启后端服务（读取新地址）
go run mian.go
```

日志会显示：
```
[Listener] 检测到节点重启，清空旧数据，从第 1 块重新扫描
[Config] MARKET_ADDR: 0x新地址...
```

---

## 七、合约地址（本地）

部署后地址记录在 `.env` 文件：

```bash
cat /home/code/work_nft/.env
```

| 变量 | 说明 |
|------|------|
| `NFT_ADDR` | AuctionNFT 合约 |
| `MARKET_ADDR` | AuctionMarket Proxy（永不变） |
| `ERC20_ADDR` | MockERC20 (mUSDC) |
| `MARKET_IMPL_V3` | Implementation V3 地址 |
