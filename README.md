# Lombard DeFi Vault script

A TypeScript script (ethers v6) for the [Lombard DeFi Vault](https://app.veda.tech/vaults/Lombard-DeFi-Vault) on Ethereum mainnet. It does the four things the challenge asks for:

1. Deposits LBTC into the vault
2. Reads the wallet's vault balance
3. Withdraws
4. Displays live metadata: APY, TVL, token symbol and decimals, vault name

![Demo of the local UI: load vault metadata, create a test wallet, deposit, withdraw](docs/demo.gif)

*The optional local UI on a mainnet fork. It calls the same code as the CLI.*

## Quick start

```bash
npm install
cp .env.example .env
npm run info        # read-only: prints the vault metadata
```

## Commands

| Command | What it does | Needs |
|---|---|---|
| `npm run info` | Metadata only. Read only. | Nothing |
| `npm run fork` | Full deposit and withdraw flow on a local mainnet fork. | [Anvil](https://book.getfoundry.sh/anvil/) |
| `npm run ui` | The same flow as a small web page, on a local mainnet fork. | [Anvil](https://book.getfoundry.sh/anvil/) |
| `npm start` | Full flow on mainnet with real transactions. | `PRIVATE_KEY`, a little LBTC and ETH |

### On a fork (no key, no funds)

```bash
anvil --fork-url https://ethereum-rpc.publicnode.com    # terminal 1

RPC_URL=http://127.0.0.1:8545 npm run fork              # terminal 2: CLI
RPC_URL=http://127.0.0.1:8545 npm run ui                # or the UI, at http://127.0.0.1:3000
```

Both generate a fresh wallet and write test ETH and LBTC into the fork's state. Everything after that runs against the real deployed contracts. The UI is fork only by design, so no real key is ever typed into a browser.

### On mainnet

Put a throwaway wallet's key in `.env` as `PRIVATE_KEY`, then run `npm start`. It sends four transactions (two approvals, the deposit, the withdrawal request), about 436,000 gas in total on the fork. The default deposit is 0.000001 LBTC; change it with `DEPOSIT_AMOUNT`.

## Sample output

From a fork run on 12 December 2026:

```
Vault: Lombard BTC Vault
APY: 2.83% (7-day)
TVL: $42,283,893 (881.68 BTC across Ethereum, Base, BNB Chain)
Token: LBTCv (8 decimals)

Wallet: 0xbb00bC381684fe6Fcda6A9308019A33CDF4307EF (fork test wallet)
Balance before: 0.000000
Depositing...
Balance after: 0.000001
Withdrawing...
Balance final: 0.000000
Withdrawal queued: 0.000001 LBTC, payable after ~1h, valid for 20 days
Request ID: 0x38536aad269f896261ce7aece2b342088197de937bdc77fab0d2459d2651e302
✅ Complete!
```

The vault's on-chain name is "Lombard BTC Vault". "Lombard DeFi Vault" is the label in Veda's app.

## How the vault works

The vault is a Veda BoringVault, which is not ERC-4626: there is no single `deposit`/`withdraw` pair on the vault. Deposits go in through a teller and withdrawals go out through a queue.

| Contract | Address | Role |
|---|---|---|
| BoringVault | [`0x5401…D57c`](https://etherscan.io/address/0x5401b8620E5FB570064CA9114fd1e135fd77D57c) | Holds assets. Is the share token (LBTCv). |
| Teller | [`0x4E8f…9bab`](https://etherscan.io/address/0x4E8f5128F473C6948127f9Cbca474a6700F99bab) | Deposits. |
| Accountant | [`0x2863…3dCE`](https://etherscan.io/address/0x28634D0c5edC67CF2450E74deA49B90a4FF93dCE) | Share price. |
| BoringOnChainQueue | [`0x4a20…88cB`](https://etherscan.io/address/0x4a20F4948c435fDA923399F89800CdC373de88cB) | Withdrawal requests. |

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

The script sends steps 1, 2, 6 and 7. Steps 3 to 5 and 8 happen inside those transactions. Steps 9 and 10 are the solver's.

What I found by reading the contracts' live state:

- **Only LBTC can be deposited.** The teller's `assetData` shows deposits disabled for WBTC and cbBTC.
- **The deposit approval goes to the vault, not the teller.** The vault pulls the tokens.
- **Withdrawals are not instant.** The teller has no public withdraw function. A request on the queue takes the shares immediately, and a solver pays out LBTC later. For LBTC a request matures after 1 hour and must stay valid for at least 20 days.
- **"Balance final: 0.000000" is the share balance.** It is zero as soon as the request lands. The LBTC arrives in a separate transaction from the solver, which the script cannot trigger, so it prints the request ID and the quoted amount.
- **No share lock right now.** `shareLockPeriod` is 0. The script still checks it and waits out a short lock if one is ever set.

## Where the metadata comes from

| Field | Source |
|---|---|
| Name, symbol, decimals | The vault contract |
| APY | Veda's public performance API, 7-day trailing. It is an average over time, so it cannot come from one on-chain read. Prints "unavailable" if the API is down. |
| TVL | On-chain: share supply × share price (accountant) × BTC/USD (Chainlink). Shares also exist on Base and BNB Chain, so their supply is added when those RPCs respond. The output lists the chains counted. |

## Design choices

- **Pre-flight checks** (paused state, asset allowed, LBTC and ETH balance) run before any transaction, so a doomed run fails with a clear message and spends no gas.
- **Slippage guard on deposit:** `minimumMint` is the quoted share amount less 0.5%.
- **The CLI withdraws only what the run minted,** so an existing position in the wallet is left alone.
- **Withdrawal discount of 1 bp,** the value Lombard's own SDK uses, clamped to the queue's allowed range (0 to 10 bps).
- **Approvals are for the exact amount** and skipped when the allowance already covers it.
- **Direct contract calls with ethers,** no protocol SDK, so the integration itself is visible.

## Limits

- It does not wait for the solver's payout or cancel a request (`cancelOnChainWithdraw`).
- It does not deposit from Base or BNB Chain.
- I verified the full flow on a mainnet fork. I have not run it with real funds on mainnet.

## Project layout

```
src/index.ts     CLI: metadata, deposit, balance, withdraw
src/vault.ts     contract calls: pre-flight checks, deposit, withdrawal request
src/metadata.ts  APY (Veda API) and TVL (on-chain)
src/config.ts    addresses and ABIs
src/fork.ts      fork-only wallet funding
src/web.ts       local server for the UI (Node's built-in http, no extra dependencies)
web/index.html   the UI page
```

TypeScript is pinned to v5 because the current `ts-node` does not run on TypeScript 7.
