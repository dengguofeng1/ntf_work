package models

import "gorm.io/gorm"

// AuctionEvent 记录合约发出的拍卖相关事件
type AuctionEvent struct {
	gorm.Model
	EventType   string `gorm:"index"`       // AuctionCreated / BidPlaced / AuctionEnded / NFTMinted
	AuctionId   uint64 `gorm:"index"`       // 拍卖ID（NFTMinted 时为0）
	TokenId     uint64 `gorm:"index"`       // NFT tokenId
	TxHash      string `gorm:"uniqueIndex"` // 交易哈希
	BlockNumber uint64 `gorm:"index"`       // 区块高度
	Contract    string                      // 合约地址
	Sender      string `gorm:"index"`       // 卖家 / 出价者 / 获胜者 / 铸造接收者
	Amount      string                      // 出价金额（wei 字符串，BidPlaced/AuctionEnded）
	AmountUsd   string                      // 美元价值（18位小数字符串）
	RawData     string                      // JSON 原始数据
}
