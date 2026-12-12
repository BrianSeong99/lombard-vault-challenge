# Lombard DeFi Vault script

Deposit LBTC into the [Lombard DeFi Vault](https://app.veda.tech/vaults/Lombard-DeFi-Vault), read your vault balance, request a withdrawal, and print live vault metadata. A TypeScript script calls the vault's contracts on Ethereum mainnet directly with ethers.

## Demo

<img src="media/mainnet-run.gif" width="720" alt="The local page on Ethereum mainnet: MetaMask connects, 0.000001 LBTC is deposited for vault shares, and a withdrawal is queued, with an Etherscan link for each transaction">

A run on Ethereum mainnet on 12 December 2026. MetaMask connects, then signs four transactions: the LBTC approval, the deposit, the share approval, and the withdrawal request. Depositing 0.000001 LBTC returns 0.00000097 LBTCv. The withdrawal sends the shares to the queue and shows the LBTC payable in about an hour.

| Step | Transaction |
| --- | --- |
| Approve LBTC | [`0x0f161cd9…0fd3f3`](https://etherscan.io/tx/0x0f161cd9d93dbf4887b27398c0da67a2b34b9317f6f3bda40301f29f260fd3f3) |
| Deposit | [`0xd8bd918b…231192`](https://etherscan.io/tx/0xd8bd918bd9ccaebfab0b5dae3d8316e05f7b493f49ff3d563c7cd64b46231192) |
| Approve shares | [`0xe311a2c2…3b7c3d`](https://etherscan.io/tx/0xe311a2c217c497f31095d7092c429e579923e138296901cbadd0e93f0e3b7c3d) |
| Request withdrawal | [`0x5155a905…f7ac98`](https://etherscan.io/tx/0x5155a905605999959449c612b79ac1891c3c71792d8e84df5aa64531a6f7ac98) |

The page and the script share the same contract calls. [The same flow on a fork](docs/running.md#run-on-a-fork) needs no wallet or funds.

## Choose how to run it

| Command | What it does | What you need |
| --- | --- | --- |
| `npm run info` | Prints the vault name, APY, TVL, and token. Read only. | Nothing. |
| `npm run fork` | Runs the full deposit and withdrawal flow from the terminal on a mainnet fork. | [Anvil](https://book.getfoundry.sh/anvil/). No key or funds. |
| `npm run ui` | Serves the page from the demo on mainnet. MetaMask signs each transaction. | MetaMask with a little LBTC and ETH for gas. |
| `RPC_URL=http://127.0.0.1:8545 npm run ui` | Serves the same page on a mainnet fork, with a test wallet. | Anvil. No key or funds. |
| `npm start` | Runs the full flow on mainnet from the terminal. | A wallet key in `.env`, a little LBTC, and ETH for gas. |

Start with `npm install`, `cp .env.example .env`, and `npm run info`. [Running the script](docs/running.md) covers the fork, the page, mainnet, and sample output.

## How the script works

1. **Read.** The script reads the vault's name, symbol, and decimals from the vault contract. APY comes from Veda's performance API. TVL is share supply times share price times BTC/USD, computed on-chain.
2. **Deposit.** It approves the vault to pull LBTC, then calls `deposit` on the teller with a minimum share amount. The vault mints LBTCv shares to the wallet.
3. **Withdraw.** It approves the queue to take the shares, then calls `requestOnChainWithdraw`. The shares leave the wallet at once. A solver pays the LBTC about an hour later in its own transaction.

```mermaid
sequenceDiagram
    autonumber
    participant S as Script
    participant L as LBTC token
    participant T as Teller
    participant V as BoringVault
    participant Q as BoringOnChainQueue
    participant X as Solver

    Note over S,V: Deposit
    S->>L: approve(vault, amount)
    S->>T: deposit(LBTC, amount, minimumMint)
    T->>V: enter()
    V->>L: pull LBTC from wallet
    V-->>S: mint LBTCv shares

    Note over S,Q: Withdraw request
    S->>V: approve(queue, shares)
    S->>Q: requestOnChainWithdraw(LBTC, shares, discount, deadline)
    Q->>V: take shares from wallet

    Note over S,X: About 1 hour later, outside the script
    X->>Q: solveOnChainWithdraws(request)
    X-->>S: LBTC paid to wallet
```

The script sends steps 1, 2, 6, and 7. Steps 3 to 5 and 8 happen inside those transactions. Steps 9 and 10 belong to the solver.

For the contracts, the code layout, and what I found reading them, see the [architecture](docs/architecture.md).
