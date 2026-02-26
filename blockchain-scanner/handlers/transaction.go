package handlers

import (
	"blockchain-scanner/database"
	"blockchain-scanner/models"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
)

// CreateTransaction 创建单笔交易
func CreateTransaction(c *gin.Context) {
	var input struct {
		TxHash      string `json:"tx_hash" binding:"required"`
		BlockNumber uint64 `json:"block_number"`
		From        string `json:"from"`
		To          string `json:"to"`
		Value       string `json:"value"`
	}

	if err := c.ShouldBindJSON(&input); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	tx := models.Transaction{
		TxHash:      input.TxHash,
		BlockNumber: input.BlockNumber,
		From:        input.From,
		To:          input.To,
		Value:       input.Value,
	}

	if err := database.DB.Create(&tx).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"message": "Transaction created successfully",
		"data":    tx})
}

// GetTransactions 获取所有交易列表
func GetTransactions(c *gin.Context) {
	var transactions []models.Transaction
	database.DB.Order("block_number desc").Find(&transactions)
	c.JSON(http.StatusOK, gin.H{
		"data":  transactions,
		"count": len(transactions)})
}

// GetTransactionByHash 根据哈希查询交易
func GetTransactionByHash(c *gin.Context) {
	hash := c.Param("hash")

	var tx models.Transaction

	if err := database.DB.Where("tx_hash = ?", hash).First(&tx).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "交易不存在"})
		return
	}

	c.JSON(http.StatusOK, tx)
}

// GetTransactionsByPage 分页查询
func GetTransactionsByPage(c *gin.Context) {
	page := c.DefaultQuery("page", "1")
	limit := c.DefaultQuery("limit", "10")

	// 转换为整数
	pageInt, _ := strconv.Atoi(page)
	limitInt, _ := strconv.Atoi(limit)

	var transactions []models.Transaction
	offset := (pageInt - 1) * limitInt

	database.DB.
		Order("block_number desc").
		Offset(offset).
		Limit(limitInt).
		Find(&transactions)

	c.JSON(200, gin.H{"data": transactions})
}
