// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/**
 * @title MockERC20
 * @dev 一个简单的可铸造 ERC20 代币，用于测试和本地部署。
 *      在主网 / Sepolia 上，你会将其替换为实际的 ERC20 地址。
 */
contract MockERC20 is ERC20 {
    uint8 private _decimals;

    constructor(
        string memory name,
        string memory symbol,
        uint8 decimalsValue
    ) ERC20(name, symbol) {
        _decimals = decimalsValue;
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    /**
     * @notice 给指定地址铸造 `amount` 数量的代币（为测试目的开放）。
     */
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
