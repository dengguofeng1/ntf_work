package handlers

import (
	"net/http"

	"blockchain-scanner/database"
	"blockchain-scanner/models"

	"github.com/gin-gonic/gin"
)

// GetAuctionEvents GET /api/events?type=BidPlaced
func GetAuctionEvents(c *gin.Context) {
	var events []models.AuctionEvent
	query := database.DB.Order("id desc")

	if eventType := c.Query("type"); eventType != "" {
		query = query.Where("event_type = ?", eventType)
	}

	query.Find(&events)
	c.JSON(http.StatusOK, gin.H{"count": len(events), "data": events})
}

// GetEventsByAuction GET /api/events/auction/:id
func GetEventsByAuction(c *gin.Context) {
	id := c.Param("id")
	var events []models.AuctionEvent

	database.DB.Where("auction_id = ?", id).Order("block_number asc").Find(&events)
	c.JSON(http.StatusOK, gin.H{"auction_id": id, "count": len(events), "data": events})
}

// GetNFTHistory GET /api/nft/:tokenId/history
// 返回某个 NFT 的完整历史：铸造 → 历次拍卖 → 出价 → 成交
func GetNFTHistory(c *gin.Context) {
	tokenId := c.Param("tokenId")

	// 找到该 tokenId 参与的所有拍卖ID
	var auctionEvents []models.AuctionEvent
	database.DB.
		Where("token_id = ? AND event_type = ?", tokenId, "AuctionCreated").
		Find(&auctionEvents)

	auctionIds := make([]uint64, 0, len(auctionEvents))
	for _, e := range auctionEvents {
		auctionIds = append(auctionIds, e.AuctionId)
	}

	// 查询铸造 + 所有相关拍卖事件
	var history []models.AuctionEvent
	database.DB.
		Where("(token_id = ? AND event_type = 'NFTMinted') OR auction_id IN ?", tokenId, auctionIds).
		Order("block_number asc").
		Find(&history)

	// 找到最终持有者（最后一个 AuctionEnded 的 sender）
	var winner string
	for i := len(history) - 1; i >= 0; i-- {
		if history[i].EventType == "AuctionEnded" {
			winner = history[i].Sender
			break
		}
	}

	c.JSON(http.StatusOK, gin.H{
		"token_id":       tokenId,
		"current_holder": winner,
		"event_count":    len(history),
		"history":        history,
	})
}

// GetUserBids GET /api/user/:address/bids
// 返回某个地址的所有出价记录
func GetUserBids(c *gin.Context) {
	address := c.Param("address")

	var bids []models.AuctionEvent
	database.DB.
		Where("sender = ? AND event_type = 'BidPlaced'", address).
		Order("block_number desc").
		Find(&bids)

	// 统计参与的拍卖数
	auctionSet := map[uint64]bool{}
	for _, b := range bids {
		auctionSet[b.AuctionId] = true
	}

	// 查看赢得的拍卖
	var wins []models.AuctionEvent
	database.DB.
		Where("sender = ? AND event_type = 'AuctionEnded'", address).
		Find(&wins)

	c.JSON(http.StatusOK, gin.H{
		"address":          address,
		"total_bids":       len(bids),
		"auctions_entered": len(auctionSet),
		"auctions_won":     len(wins),
		"bids":             bids,
	})
}
