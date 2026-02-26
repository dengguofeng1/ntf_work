// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import "@openzeppelin/contracts/token/ERC721/extensions/ERC721URIStorage.sol";
import "@openzeppelin/contracts/access/Ownable.sol";

/**
 * @title AuctionNFT
 * @dev ERC721 NFT 合约，支持铸造带有元数据 URI 的代币。
 *      只有合约拥有者可以铸造新代币。
 */
contract AuctionNFT is ERC721URIStorage, Ownable {
    uint256 private _nextTokenId;

    event NFTMinted(address indexed to, uint256 indexed tokenId, string tokenURI);

    constructor(
        string memory name,
        string memory symbol,
        address initialOwner
    ) ERC721(name, symbol) Ownable(initialOwner) {}

    /**
     * @notice 给指定地址铸造一个新的 NFT，并设置元数据 URI。
     * @param to      接收 NFT 的地址。
     * @param uri     指向代币元数据 JSON 的 IPFS / HTTP URI。
     * @return tokenId 新铸造的代币 ID。
     */
    function mint(address to, string calldata uri) external onlyOwner returns (uint256 tokenId) {
        tokenId = _nextTokenId;
        _nextTokenId++;
        _safeMint(to, tokenId);
        _setTokenURI(tokenId, uri);
        emit NFTMinted(to, tokenId, uri);
    }

    /**
     * @notice 返回已铸造的代币总数。
     */
    function totalMinted() external view returns (uint256) {
        return _nextTokenId;
    }
}
