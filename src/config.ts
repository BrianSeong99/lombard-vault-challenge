// Addresses and ABIs for the Lombard DeFi Vault (LBTCv), a Veda BoringVault on Ethereum mainnet.
// Addresses were cross-checked against Lombard's public SDK and read back on-chain
// (teller.vault(), queue.boringVault() and teller.accountant() all point at each other).

export const CHAIN_ID = 1n;

export const ADDRESSES = {
  /** BoringVault. Also the ERC-20 share token (LBTCv). Deposit approvals go to this address. */
  vault: "0x5401b8620E5FB570064CA9114fd1e135fd77D57c",
  /** Teller: entry point for deposits. */
  teller: "0x4E8f5128F473C6948127f9Cbca474a6700F99bab",
  /** Accountant: share price oracle. */
  accountant: "0x28634D0c5edC67CF2450E74deA49B90a4FF93dCE",
  /** BoringOnChainQueue: withdrawals are requests that a solver fills later. */
  queue: "0x4a20F4948c435fDA923399F89800CdC373de88cB",
  /** LBTC: the only asset the teller accepts for deposits, and the withdrawal asset. */
  lbtc: "0x8236a87084f8B84306f72007F36F2618A5634494",
  /** Chainlink BTC / USD feed, used to express TVL in dollars. */
  btcUsdFeed: "0xF4030086522a5bEEa4988F8cA5B36dbC97BeE88c",
} as const;

/** The vault's shares also exist on these chains, so TVL has to count their supply too. */
export const OTHER_SHARE_CHAINS = [
  { name: "Base", rpc: "https://base-rpc.publicnode.com" },
  { name: "BNB Chain", rpc: "https://bsc-rpc.publicnode.com" },
] as const;

/** Veda's public performance API (the same source the Veda app uses for APY). */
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
  "function isPaused() view returns (bool)",
  "function shareLockPeriod() view returns (uint64)",
  "function shareUnlockTime(address) view returns (uint256)",
  "function assetData(address) view returns (bool allowDeposits, bool allowWithdraws, uint16 sharePremium)",
  "function deposit(address depositAsset, uint256 depositAmount, uint256 minimumMint) payable returns (uint256 shares)",
];

export const ACCOUNTANT_ABI = [
  "function base() view returns (address)",
  "function getRateInQuoteSafe(address quote) view returns (uint256)",
];

export const QUEUE_ABI = [
  "function isPaused() view returns (bool)",
  "function withdrawAssets(address) view returns (bool allowWithdraws, uint24 secondsToMaturity, uint24 minimumSecondsToDeadline, uint16 minDiscount, uint16 maxDiscount, uint96 minimumShares, uint256 withdrawCapacity)",
  "function previewAssetsOut(address assetOut, uint128 amountOfShares, uint16 discount) view returns (uint128)",
  "function requestOnChainWithdraw(address assetOut, uint128 amountOfShares, uint16 discount, uint24 secondsToDeadline) returns (bytes32 requestId)",
  "event OnChainWithdrawRequested(bytes32 indexed requestId, address indexed user, address indexed assetOut, uint96 nonce, uint128 amountOfShares, uint128 amountOfAssets, uint40 creationTime, uint24 secondsToMaturity, uint24 secondsToDeadline)",
];

export const CHAINLINK_ABI = [
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80, int256 answer, uint256, uint256 updatedAt, uint80)",
];
