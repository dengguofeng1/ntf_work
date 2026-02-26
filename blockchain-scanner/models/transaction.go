package models

import (
    "time"
    "gorm.io/gorm"
)

// Transaction 表示一笔区块链交易
type Transaction struct {
    
    gorm.Model
    

    TxHash      string    `gorm:"uniqueIndex;not null"`
    

    BlockNumber uint64    `gorm:"index"`
    BlockTime   time.Time
    

    From        string    `gorm:"index"`
    To          string    `gorm:"index"`

    Value       string   
    
    GasUsed     uint64
    GasPrice    string
}
