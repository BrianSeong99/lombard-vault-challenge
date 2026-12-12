# Lombard DeFi Vault script

A TypeScript script (ethers v6) that talks to the [Lombard DeFi Vault](https://app.veda.tech/vaults/Lombard-DeFi-Vault) on Ethereum mainnet. It prints live vault metadata, deposits LBTC, reads the share balance, and withdraws.

![Demo of the local UI: load vault metadata, create a test wallet, deposit, withdraw](docs/demo.gif)

The recording shows the optional local UI running against a mainnet fork. It calls the same code as the CLI.

## Run it

```bash
npm install
cp .env.example .env
```

| Command | What it does | Needs |
|---|---|---|
| `npm run info` | Metadata only (name, APY, TVL, token). Read only. | Nothing |
| `npm run fork` | Full deposit and withdraw flow against a local mainnet fork. | [Anvil](https://book.getfoundry.sh/anvil/) |
| `npm run ui` | The same flow as a small web page, on a local mainnet fork. | [Anvil](https://book.getfoundry.sh/anvil/) |
| `npm start` | Full flow on mainnet with real transactions. | `PRIVATE_KEY`, a little LBTC and ETH |

**Fork mode** needs no key and no funds. Start a fork, then point the script at it:

```bash
anvil --fork-url https://ethereum-rpc.publicnode.com
RPC_URL=http://127.0.0.1:8545 npm run fork
```

The script generates a fresh wallet and writes test ETH and 100 sats of LBTC into the fork's state. Everything after that runs against the real deployed contracts.

**The UI** also runs on a fork. With Anvil running as above:

```bash
RPC_URL=http://127.0.0.1:8545 npm run ui
```

Open http://127.0.0.1:3000. It is fork only by design: it creates its own throwaway wallet, so no real key is ever typed into a browser. For mainnet, use the CLI.

**Mainnet** sends four transactions (two approvals, the deposit, the withdrawal request). On the fork they used about 436,000 gas in total. The default deposit is 0.000001 LBTC; change it with `DEPOSIT_AMOUNT`.

## Output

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

The vault's on-chain name is "Lombard BTC Vault"; "Lombard DeFi Vault" is the label in Veda's app.

## How the vault works

The vault is a Veda BoringVault, which is not ERC-4626. There is no single `deposit`/`withdraw` pair on the vault. Four contracts are involved:

| Contract | Address | Role |
|---|---|---|
| BoringVault | `0x5401b8620E5FB570064CA9114fd1e135fd77D57c` | Holds assets. Is the share token (LBTCv). |
| Teller | `0x4E8f5128F473C6948127f9Cbca474a6700F99bab` | Deposits. |
| Accountant | `0x28634D0c5edC67CF2450E74deA49B90a4FF93dCE` | Share price. |
| BoringOnChainQueue | `0x4a20F4948c435fDA923399F89800CdC373de88cB` | Withdrawals. |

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

Things I found by reading the contracts' live state, which shaped the script:

- **Only LBTC can be deposited.** The teller's `assetData` shows deposits disabled for WBTC and cbBTC.
- **The deposit approval goes to the vault, not the teller.** The vault pulls the tokens.
- **Withdrawals are not instant.** The teller has no public withdraw function. You call `requestOnChainWithdraw` on the queue, which takes your shares immediately, and a solver pays out LBTC later. For LBTC the request matures after 1 hour and must stay valid for at least 20 days.
- **So "Balance final: 0.000000" is the share balance.** It is zero as soon as the request lands. The LBTC arrives in a separate transaction sent by the solver, which the script cannot trigger. It prints the request ID and the quoted LBTC amount so the payout can be tracked.
- **No share lock right now.** `shareLockPeriod` is 0. The script still checks it and waits out a short lock if one is ever set.

## Where the metadata comes from

- **Name, symbol, decimals:** read from the vault contract.
- **APY:** Veda's public performance API, 7-day trailing. APY is an average over time, so it cannot come from a single on-chain read. If the API is down the script prints "unavailable" and carries on.
- **TVL:** computed on-chain as share supply x share price (accountant) x BTC/USD (Chainlink). Shares also exist on Base and BNB Chain, so their supply is added when those RPCs respond. The line lists which chains were counted.

## Design choices

- **Pre-flight checks** (paused state, asset allowed, LBTC and ETH balance) run before any transaction, so a doomed run fails with a clear message and spends no gas.
- **Slippage guard on deposit:** `minimumMint` is the quoted share amount less 0.5%.
- **Withdraws only what this run minted,** so an existing position in the wallet is left alone.
- **Withdrawal discount of 1 bp,** the value Lombard's own SDK uses, clamped to the queue's allowed range (0 to 10 bps).
- **Approvals are for the exact amount** and skipped when the allowance already covers it.

## Not covered

- Waiting for the solver's payout, or cancelling a request (`cancelOnChainWithdraw`).
- Deposits from Base or BNB Chain.
- I verified the full flow on a mainnet fork. I have not run it with real funds on mainnet.

## Layout

```
src/index.ts     CLI: metadata, deposit, balance, withdraw
src/vault.ts     the contract calls: pre-flight checks, deposit, withdrawal request
src/metadata.ts  APY (Veda API) and TVL (on-chain)
src/config.ts    addresses and ABIs
src/fork.ts      fork-only wallet funding
src/web.ts       local server for the UI (Node's built-in http, no extra dependencies)
web/index.html   the UI page
```

TypeScript is pinned to v5 because the current `ts-node` does not run on TypeScript 7.
