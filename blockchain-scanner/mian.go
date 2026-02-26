package main

import (
	"context"
	"log"
	"os"

	"blockchain-scanner/database"
	"blockchain-scanner/handlers"
	"blockchain-scanner/listener"
	"blockchain-scanner/models"

	"github.com/ethereum/go-ethereum/common"
	"github.com/gin-gonic/gin"
	"github.com/joho/godotenv"
)

func main() {
	// 加载 work_nft/.env
	godotenv.Load("../.env")

	nftAddr    := os.Getenv("NFT_ADDR")
	marketAddr := os.Getenv("MARKET_ADDR")
	if nftAddr == "" || marketAddr == "" {
		log.Fatal("请先部署合约：NFT_ADDR / MARKET_ADDR 未设置")
	}
	contractAddresses := []common.Address{
		common.HexToAddress(nftAddr),
		common.HexToAddress(marketAddr),
	}
	log.Println("[Config] NFT_ADDR   :", nftAddr)
	log.Println("[Config] MARKET_ADDR:", marketAddr)

	// 数据库
	database.Connect()
	database.DB.AutoMigrate(&models.Transaction{}, &models.AuctionEvent{})

	// 启动区块链事件监听（后台 goroutine）
	l, err := listener.New("http://127.0.0.1:8545", contractAddresses)
	if err != nil {
		log.Fatal("监听器初始化失败:", err)
	}
	go l.Start(context.Background())

	// HTTP 路由
	r := gin.Default()

	api := r.Group("/api")
	{
		// 原有交易接口
		api.POST("/transactions", handlers.CreateTransaction)
		api.GET("/transactions", handlers.GetTransactions)
		api.GET("/transactions/:hash", handlers.GetTransactionByHash)
		api.GET("/transactions/page", handlers.GetTransactionsByPage)

		// 拍卖事件接口
		api.GET("/events", handlers.GetAuctionEvents)                // ?type=BidPlaced
		api.GET("/events/auction/:id", handlers.GetEventsByAuction) // 按拍卖ID查

		// NFT 历史
		api.GET("/nft/:tokenId/history", handlers.GetNFTHistory)

		// 用户记录
		api.GET("/user/:address/bids", handlers.GetUserBids)
	}

	r.Run(":8080")
}
