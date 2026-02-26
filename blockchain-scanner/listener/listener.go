package listener

import (
	"context"
	"fmt"
	"log"
	"math/big"
	"time"

	"blockchain-scanner/database"
	"blockchain-scanner/models"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/ethclient"
)

// 事件签名 topic（keccak256 of 函数签名）
var (
	topicAuctionCreated = crypto.Keccak256Hash([]byte("AuctionCreated(uint256,address,address,uint256,uint256,uint256)"))
	topicBidPlaced      = crypto.Keccak256Hash([]byte("BidPlaced(uint256,address,address,uint256,uint256)"))
	topicAuctionEnded   = crypto.Keccak256Hash([]byte("AuctionEnded(uint256,address,address,uint256,uint256)"))
	topicNFTMinted      = crypto.Keccak256Hash([]byte("NFTMinted(address,uint256,string)"))
)

type Listener struct {
	client    *ethclient.Client
	contracts []common.Address
	lastBlock uint64
}

func New(rpcURL string, contracts []common.Address) (*Listener, error) {
	client, err := ethclient.Dial(rpcURL)
	if err != nil {
		return nil, fmt.Errorf("连接节点失败: %w", err)
	}

	// 从数据库找到上次记录的最后区块，断点续扫
	var lastBlock uint64
	database.DB.Model(&models.AuctionEvent{}).Select("COALESCE(MAX(block_number), 0)").Scan(&lastBlock)

	log.Println("[Listener] 已连接到节点:", rpcURL)
	if lastBlock > 0 {
		log.Printf("[Listener] 检测到断点，从第 %d 块继续扫描", lastBlock)
	}
	return &Listener{client: client, contracts: contracts, lastBlock: lastBlock}, nil
}

// Start 每3秒轮询一次新事件，直到 ctx 取消
func (l *Listener) Start(ctx context.Context) {
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := l.poll(ctx); err != nil {
				log.Println("[Listener] 轮询错误:", err)
			}
		}
	}
}

func (l *Listener) poll(ctx context.Context) error {
	header, err := l.client.HeaderByNumber(ctx, nil)
	if err != nil {
		return err
	}
	currentBlock := header.Number.Uint64()

	// 第一次运行且数据库无记录：从当前块开始
	if l.lastBlock == 0 {
		l.lastBlock = currentBlock
		log.Printf("[Listener] 从第 %d 块开始监听", currentBlock)
		return nil
	}

	// 检测到节点重启（链上区块号比数据库记录的还小）
	if currentBlock < l.lastBlock {
		log.Printf("[Listener] 检测到节点重启，清空旧数据，从第 1 块重新扫描")
		database.DB.Exec("TRUNCATE TABLE auction_events RESTART IDENTITY")
		l.lastBlock = 0
		return nil
	}

	if l.lastBlock >= currentBlock {
		return nil
	}

	query := ethereum.FilterQuery{
		FromBlock: new(big.Int).SetUint64(l.lastBlock + 1),
		ToBlock:   new(big.Int).SetUint64(currentBlock),
		Addresses: l.contracts,
	}

	logs, err := l.client.FilterLogs(ctx, query)
	if err != nil {
		return err
	}

	for _, vLog := range logs {
		if len(vLog.Topics) == 0 {
			continue
		}

		event := &models.AuctionEvent{
			TxHash:      vLog.TxHash.Hex(),
			BlockNumber: vLog.BlockNumber,
			Contract:    vLog.Address.Hex(),
		}

		switch vLog.Topics[0] {

		case topicAuctionCreated:
			// topics: [sig, auctionId(indexed), seller(indexed)]
			// data:   [nftContract(32), tokenId(32), startPrice(32), endTime(32)]
			event.EventType = "AuctionCreated"
			event.AuctionId = new(big.Int).SetBytes(vLog.Topics[1].Bytes()).Uint64()
			event.Sender = common.HexToAddress(vLog.Topics[2].Hex()).Hex()
			if len(vLog.Data) >= 64 {
				event.TokenId = new(big.Int).SetBytes(vLog.Data[32:64]).Uint64()
			}

		case topicBidPlaced:
			// topics: [sig, auctionId(indexed), bidder(indexed)]
			// data:   [token(32), amount(32), usdValue18(32)]
			event.EventType = "BidPlaced"
			event.AuctionId = new(big.Int).SetBytes(vLog.Topics[1].Bytes()).Uint64()
			event.Sender = common.HexToAddress(vLog.Topics[2].Hex()).Hex()
			if len(vLog.Data) >= 96 {
				event.Amount    = new(big.Int).SetBytes(vLog.Data[32:64]).String()
				event.AmountUsd = new(big.Int).SetBytes(vLog.Data[64:96]).String()
			}

		case topicAuctionEnded:
			// topics: [sig, auctionId(indexed), winner(indexed)]
			// data:   [token(32), amount(32), usdValue18(32)]
			event.EventType = "AuctionEnded"
			event.AuctionId = new(big.Int).SetBytes(vLog.Topics[1].Bytes()).Uint64()
			event.Sender = common.HexToAddress(vLog.Topics[2].Hex()).Hex()
			if len(vLog.Data) >= 96 {
				event.Amount    = new(big.Int).SetBytes(vLog.Data[32:64]).String()
				event.AmountUsd = new(big.Int).SetBytes(vLog.Data[64:96]).String()
			}

		case topicNFTMinted:
			// topics: [sig, to(indexed), tokenId(indexed)]
			event.EventType = "NFTMinted"
			event.Sender = common.HexToAddress(vLog.Topics[1].Hex()).Hex()
			event.TokenId = new(big.Int).SetBytes(vLog.Topics[2].Bytes()).Uint64()

		default:
			continue
		}

		database.DB.Create(event)
		log.Printf("[Event] %s | auction=%d | from=%s | block=%d",
			event.EventType, event.AuctionId, event.Sender[:10]+"...", event.BlockNumber)
	}

	l.lastBlock = currentBlock
	return nil
}
