# Architecture

The Lombard DeFi Vault is a Veda BoringVault. It isn't ERC-4626, so there is no single `deposit` and `withdraw` on the vault. Deposits go in through a teller and withdrawals go out through a queue. I call each contract directly with ethers.

## Contracts

| Contract | Address | Role |
| --- | --- | --- |
| BoringVault | [`0x5401…D57c`](https://etherscan.io/address/0x5401b8620E5FB570064CA9114fd1e135fd77D57c) | Holds the assets. Also the share token, LBTCv. |
| Teller | [`0x4E8f…9bab`](https://etherscan.io/address/0x4E8f5128F473C6948127f9Cbca474a6700F99bab) | Takes deposits and tells the vault to mint shares. |
| Accountant | [`0x2863…3dCE`](https://etherscan.io/address/0x28634D0c5edC67CF2450E74deA49B90a4FF93dCE) | Reports the share price. |
| BoringOnChainQueue | [`0x4a20…88cB`](https://etherscan.io/address/0x4a20F4948c435fDA923399F89800CdC373de88cB) | Holds withdrawal requests until a solver fills them. |
| LBTC | [`0x8236…4494`](https://etherscan.io/address/0x8236a87084f8B84306f72007F36F2618A5634494) | The deposit and withdrawal asset. |

I took the addresses from Lombard's public SDK and checked them on-chain. The teller and the queue both point back to the vault, and the teller points to the accountant.

## Code

- [src/vault.ts](../src/vault.ts) is the integration. `depositTxs` and `withdrawTxs` return the unsigned transactions for each action, with the approval first if one is needed.
- [src/index.ts](../src/index.ts) is the script. It prints the metadata, then signs and sends those transactions with the key from `.env`.
- [src/metadata.ts](../src/metadata.ts) reads the name, symbol, decimals, APY, and TVL.
- [src/web.ts](../src/web.ts) and [web/index.html](../web/index.html) are the page. The server builds the same transactions and the browser wallet signs them.
- [src/fork.ts](../src/fork.ts) makes a funded test wallet on a local fork.
- [src/config.ts](../src/config.ts) has the addresses and ABIs.

The script and the page both get their transactions from `src/vault.ts`. The only difference is who signs.

## Signing in the browser

On mainnet the page never holds a key. It asks the server for the transactions, and the server returns the target contract and calldata for each one. MetaMask signs and sends them one at a time, and the page waits for each receipt before it asks for the next signature. A deposit is two prompts, the approval and the deposit. A withdrawal request is two more.

## What I found in the contracts

- **Only LBTC can be deposited.** The teller has deposits switched off for WBTC and cbBTC.
- **The deposit approval goes to the vault.** The vault pulls the tokens, so approving the teller would not work.
- **Withdrawals are requests.** The teller has no public withdraw function. For LBTC a request matures after one hour and has to stay valid for at least 20 days.
- **The solver takes a discount.** The queue allows 0 to 10 basis points for LBTC. I offer 1, which is what Lombard's own app uses.
- **Shares aren't locked.** `shareLockPeriod` is 0, so the script withdraws right after the deposit and doesn't handle a lock.

## Where the metadata comes from

- **Name, symbol, decimals:** the vault contract.
- **APY:** Veda's public performance API, trailing seven days. An average over time can't come from one on-chain read. The script prints "unavailable" if the API is down.
- **TVL:** share supply times the accountant's share price times Chainlink BTC/USD. LBTCv also exists on Base and BNB Chain, so I add their supply when those RPCs respond. The output lists the chains it counted.
