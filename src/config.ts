// Lombard DeFi Vault (LBTCv) on Ethereum mainnet. It's a Veda BoringVault, so deposits,
// pricing and withdrawals live in separate contracts.
export const ADDRESSES = {
  vault: "0x5401b8620E5FB570064CA9114fd1e135fd77D57c", // also the LBTCv share token
  teller: "0x4E8f5128F473C6948127f9Cbca474a6700F99bab", // deposits
  accountant: "0x28634D0c5edC67CF2450E74deA49B90a4FF93dCE", // share price
  queue: "0x4a20F4948c435fDA923399F89800CdC373de88cB", // withdrawal requests
  lbtc: "0x8236a87084f8B84306f72007F36F2618A5634494",
  btcUsdFeed: "0xF4030086522a5bEEa4988F8cA5B36dbC97BeE88c", // Chainlink
} as const;

// LBTC and LBTCv both use 8 decimals.
export const DECIMALS = 8;

// LBTCv also exists on these chains, so TVL counts their supply too.
export const OTHER_SHARE_CHAINS = [
  { name: "Base", rpc: "https://base-rpc.publicnode.com" },
  { name: "BNB Chain", rpc: "https://bsc-rpc.publicnode.com" },
];

// Same API the Veda app reads its APY from.
export const VEDA_APY_URL = `https://api.sevenseas.capital/performance/ethereum/${ADDRESSES.vault}?aggregation_period=7`;

export const ERC20_ABI = [
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
];

export const TELLER_ABI = [
  "function deposit(address depositAsset, uint256 depositAmount, uint256 minimumMint) payable returns (uint256 shares)",
];

export const ACCOUNTANT_ABI = [
  "function getRateSafe() view returns (uint256)",
  "function getRateInQuoteSafe(address quote) view returns (uint256)",
];

export const QUEUE_ABI = [
  "function withdrawAssets(address) view returns (bool allowWithdraws, uint24 secondsToMaturity, uint24 minimumSecondsToDeadline, uint16 minDiscount, uint16 maxDiscount, uint96 minimumShares, uint256 withdrawCapacity)",
  "function previewAssetsOut(address assetOut, uint128 amountOfShares, uint16 discount) view returns (uint128)",
  "function requestOnChainWithdraw(address assetOut, uint128 amountOfShares, uint16 discount, uint24 secondsToDeadline) returns (bytes32 requestId)",
  "event OnChainWithdrawRequested(bytes32 indexed requestId, address indexed user, address indexed assetOut, uint96 nonce, uint128 amountOfShares, uint128 amountOfAssets, uint40 creationTime, uint24 secondsToMaturity, uint24 secondsToDeadline)",
];

export const CHAINLINK_ABI = [
  "function latestRoundData() view returns (uint80, int256 answer, uint256, uint256, uint80)",
];
