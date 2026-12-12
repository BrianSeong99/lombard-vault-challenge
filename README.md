# Lombard DeFi Vault script

Deposit LBTC into the [Lombard DeFi Vault](https://app.veda.tech/vaults/Lombard-DeFi-Vault), read your vault balance, request a withdrawal, and print live vault metadata. A TypeScript script calls the vault's contracts on Ethereum mainnet directly with ethers.

## Demo

<img src="media/demo.gif" width="720" alt="A local web page loads the vault's APY and TVL, creates a test wallet, deposits 0.0005 LBTC for vault shares, then queues a withdrawal">

On a local mainnet fork, the page loads the vault's APY, TVL and share token, then creates a funded test wallet. Depositing 0.0005 LBTC returns 0.00048958 LBTCv. Withdrawing sends the shares to the queue and shows the LBTC payable in about an hour. The page and the script share the same contract calls. On mainnet the same page connects MetaMask, and the wallet signs each transaction.

## Choose how to run it

| Command | What it does | What you need |
| --- | --- | --- |
| `npm run info` | Prints the vault name, APY, TVL, and token. Read only. | Nothing. |
| `npm run fork` | Runs the full deposit and withdrawal flow from the terminal on a mainnet fork. | [Anvil](https://book.getfoundry.sh/anvil/). No key or funds. |
| `RPC_URL=http://127.0.0.1:8545 npm run ui` | Serves the page from the demo on a mainnet fork, with a test wallet. | Anvil. No key or funds. |
| `npm run ui` | Serves the same page on mainnet. MetaMask signs each transaction. | MetaMask with a little LBTC and ETH for gas. |
| `npm start` | Runs the full flow on mainnet from the terminal. | A wallet key in `.env`, a little LBTC, and ETH for gas. |

Start with `npm install`, `cp .env.example .env`, and `npm run info`. [Running the script](docs/running.md) covers the fork, the page, mainnet, and sample output.

The full flow is verified on a mainnet fork against the deployed contracts. It has not yet been run with real funds on mainnet.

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

For the contracts, the code map, and the design choices, see the [architecture](docs/architecture.md).
