# NFT Auction Marketplace

A fully upgradeable NFT auction marketplace built with **Hardhat**, **OpenZeppelin**, and **Chainlink price feeds**.

## Features

| Feature | Details |
|---------|---------|
| **NFT Standard** | ERC-721 (OpenZeppelin `ERC721URIStorage`) |
| **Bidding currencies** | Native ETH **and** any whitelisted ERC-20 token |
| **Price oracle** | Chainlink `AggregatorV3Interface` – all bids normalised to USD (18 dec) so bidders can compare across currencies |
| **Contract upgrade** | UUPS proxy pattern (ERC-1967) – owner can upgrade the implementation in-place, preserving all storage |
| **Anti-snipe (V2)** | Configurable time-extension window: late bids extend the auction |
| **Reserve price (V2)** | Seller may set a hidden USD reserve; if not met, the NFT is returned |
| **Platform fee** | Configurable basis-point fee (default 2.5%) deducted at settlement |
| **Emergency pause** | Owner can pause all auction creation & bidding |

---

## Project Structure

```
work_nft/
├── contracts/
│   ├── AuctionNFT.sol          # ERC-721 NFT with owner-only minting
│   ├── MockERC20.sol           # Mintable ERC-20 (tests / local deploy)
│   ├── MockV3Aggregator.sol    # Chainlink price feed mock
│   ├── AuctionMarket.sol       # Core auction logic – V1 (UUPS proxy)
│   └── AuctionMarketV2.sol     # Upgraded implementation – V2
├── scripts/
│   └── deploy.ts               # Full deployment script (local + Sepolia)
├── test/
│   ├── AuctionNFT.test.ts      # Unit tests – NFT contract
│   ├── AuctionMarket.test.ts   # Unit tests – V1 auction market
│   ├── AuctionMarketV2.test.ts # Unit tests – V2 features
│   └── Integration.test.ts    # End-to-end scenario tests
├── hardhat.config.ts
├── tsconfig.json
└── .env.example
```

---

## Prerequisites

- Node.js ≥ 18
- npm ≥ 9

---

## Setup

```bash
# 1. Install dependencies
npm install

# 2. Copy environment template
cp .env.example .env
# Fill in PRIVATE_KEY, SEPOLIA_RPC_URL, ETHERSCAN_API_KEY as needed
```

---

## Common Commands

| Command | Description |
|---------|-------------|
| `npm run compile` | Compile all Solidity contracts |
| `npm test` | Run all tests against a local Hardhat node |
| `npm run coverage` | Generate test-coverage report |
| `npm run deploy:local` | Deploy to a running `npx hardhat node` |
| `npm run deploy:sepolia` | Deploy to Sepolia testnet |

---

## Architecture

### AuctionNFT

```
AuctionNFT (ERC721URIStorage, Ownable)
 └─ mint(to, uri)       onlyOwner → sequential tokenId
 └─ totalMinted()       view
```

Plain ERC-721 used to mint items that will be auctioned. Any ERC-721-compliant token can also be auctioned in the market (the seller just needs to `approve` the market contract).

---

### AuctionMarket (V1) – UUPS Proxy

```
ERC-1967 Proxy ──delegate──▶ AuctionMarket (implementation)
```

Key storage:

```solidity
AggregatorV3Interface public ethUsdFeed;
mapping(address => AggregatorV3Interface) public tokenFeeds;
uint256 public feeBps;                        // platform fee in bps
mapping(uint256 => Auction) public auctions;  // auctionId → auction
mapping(uint256 => mapping(address => mapping(address => uint256)))
    public pendingReturns;                    // outbid refunds
```

Core flow:

1. **createAuction** – Seller approves the market, then calls `createAuction(nft, tokenId, startPriceUsdCents, duration)`. The NFT is escrowed inside the contract.
2. **bidWithEth** – Bidder sends ETH. The market queries the ETH/USD Chainlink feed and converts the amount to a USD18 value. Must exceed the current highest bid (or start price if first bid).
3. **bidWithToken** – Same logic with a whitelisted ERC-20. The `token/USD` Chainlink feed is used.
4. **endAuction** – Anyone can call once `block.timestamp >= endTime`. NFT → winner; proceeds (minus fee) → seller.
5. **withdrawPending** – Outbid bidders call this to recover their funds (pull-over-push pattern).

#### Price Conversion Formulas

```
ETH bid:
  usd18 = weiAmount × ethPriceFeed / 10^feedDecimals

ERC-20 bid (tokenDecimals ≤ 18):
  normAmount = tokenAmount × 10^(18 − tokenDecimals)
  usd18      = normAmount × tokenPriceFeed / 10^feedDecimals
```

---

### AuctionMarketV2 – Upgrade

V2 extends V1 **without breaking storage layout** (new variables appended at the end):

```solidity
uint256 public extensionWindow;               // anti-snipe window (seconds)
mapping(uint256 => uint256) public reservePriceUsd18;
```

New behaviours:

| Feature | How it works |
|---------|-------------|
| **Anti-snipe** | If a bid arrives within `extensionWindow` seconds of `endTime`, the end time is pushed forward by `extensionWindow`. |
| **Reserve price** | Seller sets `reservePriceUsd18[auctionId]`. At `endAuction`, if `highestBidUsd < reserve`, the NFT returns to the seller and the bid is refunded; `ReserveNotMet` is emitted. |
| **version()** | Returns `"2.0.0"` for on-chain version identification. |

#### Upgrade Procedure

```typescript
// 1. Deploy V2 implementation and point the proxy at it
const MarketV2 = await ethers.getContractFactory("AuctionMarketV2");
const upgraded = await upgrades.upgradeProxy(proxyAddress, MarketV2);

// 2. Call the re-initializer (once per upgrade)
await upgraded.initializeV2(300); // 5-minute extension window
```

---

## Chainlink Feed Addresses (Sepolia)

| Pair | Address |
|------|---------|
| ETH / USD | `0x694AA1769357215DE4FAC081bf1f309aDC325306` |
| LINK / USD | `0xc59E3633BAAC79493d908e63626716e204A45EdF` |

Full list: https://docs.chain.link/data-feeds/price-feeds/addresses?network=ethereum

---

## Security Considerations

- **Reentrancy** – Protected by `ReentrancyGuardUpgradeable` on all state-changing public functions.
- **Pull-over-push** – Outbid refunds use `pendingReturns`; bidders withdraw explicitly.
- **Pausable** – Owner can pause `createAuction`, `bidWithEth`, and `bidWithToken` in an emergency.
- **Access control** – `onlyOwner` guards admin functions and the UUPS `_authorizeUpgrade`.
- **Stale price guard** – `_getLatestPrice` checks `answer > 0`, `updatedAt > 0`, and `answeredInRound >= roundId`.

---

## Test Coverage

```
57 passing tests across:
  AuctionNFT        – 11 tests (deployment, minting, transfers, ERC165)
  AuctionMarket V1  – 35 tests (init, price feeds, CRUD auction, bidding,
                                 withdrawal, admin, UUPS upgrade)
  AuctionMarket V2  –  7 tests (anti-snipe, reserve price, version())
  Integration       –  4 end-to-end scenarios
```

Run with coverage:
```bash
npm run coverage
```

---

## Deployment Steps (Sepolia)

1. Get Sepolia ETH from a faucet.
2. Fill `.env`:
   ```
   PRIVATE_KEY=0x...
   SEPOLIA_RPC_URL=https://sepolia.infura.io/v3/<key>
   ETHERSCAN_API_KEY=<key>
   ```
3. Deploy:
   ```bash
   npm run deploy:sepolia
   ```
   The script will:
   - Deploy `AuctionNFT`
   - Deploy `AuctionMarket` V1 behind a UUPS proxy
   - Register the LINK/USD Chainlink feed
   - Upgrade the proxy to `AuctionMarketV2`
   - Call `initializeV2(300)`

4. Verify contracts (optional):
   ```bash
   npx hardhat verify --network sepolia <IMPLEMENTATION_ADDRESS>
   ```
