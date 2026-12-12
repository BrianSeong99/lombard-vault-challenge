# Architecture

The Lombard DeFi Vault is a Veda BoringVault. It is not ERC-4626, so the vault has no single `deposit` and `withdraw` pair. Deposits go in through a teller. Withdrawals go out through a queue. The script calls each contract directly with ethers.

## Contracts

| Contract | Address | Role |
| --- | --- | --- |
| BoringVault | [`0x5401…D57c`](https://etherscan.io/address/0x5401b8620E5FB570064CA9114fd1e135fd77D57c) | Holds the assets. Also the share token, LBTCv. |
| Teller | [`0x4E8f…9bab`](https://etherscan.io/address/0x4E8f5128F473C6948127f9Cbca474a6700F99bab) | Accepts deposits and tells the vault to mint shares. |
| Accountant | [`0x2863…3dCE`](https://etherscan.io/address/0x28634D0c5edC67CF2450E74deA49B90a4FF93dCE) | Reports the share price. |
| BoringOnChainQueue | [`0x4a20…88cB`](https://etherscan.io/address/0x4a20F4948c435fDA923399F89800CdC373de88cB) | Holds withdrawal requests until a solver fills them. |
| LBTC | [`0x8236…4494`](https://etherscan.io/address/0x8236a87084f8B84306f72007F36F2618A5634494) | The deposit and withdrawal asset. |

The addresses come from Lombard's public SDK. Each was checked on-chain: the teller and the queue both point back to the vault, and the teller points to the accountant.

## Code map

| File | Responsibility |
| --- | --- |
| [src/index.ts](../src/index.ts) | The command-line flow. Prints metadata, deposits, reads balances, and requests the withdrawal. |
| [src/vault.ts](../src/vault.ts) | The contract calls. Runs the pre-flight checks, the deposit, and the withdrawal request. |
| [src/metadata.ts](../src/metadata.ts) | Reads name, symbol, and decimals. Fetches APY and computes TVL. |
| [src/config.ts](../src/config.ts) | Contract addresses and the functions the script uses from each ABI. |
| [src/fork.ts](../src/fork.ts) | Detects a local fork and funds a test wallet on it. |
| [src/web.ts](../src/web.ts) | A local HTTP server for the page, built on Node's `http` module. On mainnet it builds unsigned transactions for the browser wallet. On a fork it signs with a test wallet. |
| [web/index.html](../web/index.html) | The page from the demo. |

The command line and the page both call `src/vault.ts`, so they cannot drift apart.

## Signing in the browser

On mainnet the page never holds a key. For each step it asks the server for the next transaction, and the server returns the target contract and calldata. MetaMask signs and sends it. The page then polls the server for the receipt and asks for the next step.

The server returns one transaction at a time. If an allowance is short it returns the approval first, and the action only after that approval is mined. A deposit is therefore two prompts, and a withdrawal request is two more.

## Trace one run

1. **Check.** `preflight()` reads the teller and the queue. It stops if either is paused, if LBTC is not an allowed asset, or if the wallet lacks LBTC or ETH.
2. **Quote.** `deposit()` reads the LBTC price of one share from the accountant. It sets `minimumMint` to the quoted shares less 0.5%.
3. **Deposit.** The script approves the vault for the exact amount, then calls `teller.deposit`. The teller calls `enter()` on the vault, which pulls the LBTC and mints shares.
4. **Request.** `requestWithdraw()` reads the queue's rules for LBTC and picks a discount inside the allowed range. It approves the queue for the shares, then calls `requestOnChainWithdraw`.
5. **Report.** The script parses the request ID from the event log and prints the LBTC the solver will pay.

## What the contracts showed

- **Only LBTC can be deposited.** The teller's `assetData` has deposits off for WBTC and cbBTC.
- **The deposit approval goes to the vault.** The vault pulls the tokens, so approving the teller would fail.
- **Withdrawals are requests.** The teller has no public withdraw function. For LBTC a request matures after one hour and must stay valid for at least 20 days.
- **Shares are not locked.** `shareLockPeriod` is 0. The script still checks it and waits out a short lock if one is set.

## Metadata sources

| Field | Source |
| --- | --- |
| Name, symbol, decimals | The vault contract. |
| APY | Veda's public performance API, trailing seven days. An average over time cannot come from one on-chain read. The script prints "unavailable" if the API is down. |
| TVL | Share supply times share price from the accountant times BTC/USD from Chainlink. Shares also exist on Base and BNB Chain, so their supply is added when those RPCs respond. The output lists the chains counted. |

## Design choices

- **Direct contract calls.** The script uses ethers and no protocol SDK, so the integration is visible in one file.
- **Exact approvals.** Each approval covers the amount in use and is skipped when the allowance already covers it.
- **Scoped withdrawal.** The command line withdraws only the shares the run minted. An existing position in the wallet stays put.
- **Lombard's discount.** The withdrawal offers the solver 1 basis point, the value Lombard's SDK uses, clamped to the queue's range of 0 to 10.
- **Fork wallet by storage write.** On a fork the script writes an LBTC balance into the token's storage, then verifies it. It errors if the storage layout ever changes.
