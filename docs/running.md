# Running the script

Every mode starts the same way.

```sh
npm install
cp .env.example .env
npm run info
```

`npm run info` prints the vault metadata and sends nothing. It confirms that the RPC and Veda's API respond.

## Run on a fork

A fork needs no key and no funds. Start Anvil in one terminal.

```sh
anvil --fork-url https://ethereum-rpc.publicnode.com
```

In a second terminal, run the script or the page against it.

```sh
RPC_URL=http://127.0.0.1:8545 npm run fork
RPC_URL=http://127.0.0.1:8545 npm run ui
```

Both create a fresh wallet and write test ETH and LBTC into the fork's state. Every call after that goes to the deployed contracts. The page is served at http://127.0.0.1:3000.

<img src="../media/demo.gif" width="720" alt="The page on a local fork: a test wallet is created, 0.0005 LBTC is deposited, and a withdrawal is queued">

On a fork the page creates its own test wallet. If Anvil exits with `block not found`, the public RPC dropped a request. Start it again.

## Run on mainnet with MetaMask

1. Hold a little LBTC and ETH for gas on Ethereum mainnet in MetaMask.
2. Run `npm run ui` with `RPC_URL` at its default, then open http://127.0.0.1:3000.
3. Select **Connect MetaMask**, enter an amount, and select **Deposit**. Confirm the approval, then the deposit, in the wallet.
4. Select **Withdraw**. Confirm the approval, then the withdrawal request.

The local server reads the chain and prepares each unsigned transaction. MetaMask signs and sends it, so no key reaches the server or the page. Each prompt shows the contract being called. Check it against the [contract addresses](architecture.md#contracts) before confirming.

The withdrawal field fills with the shares the deposit minted. Shares you already held are left alone unless you raise the number.

## Run on mainnet from the terminal

1. Fund a wallet you use for nothing else with ETH for gas and a little more LBTC than the deposit.
2. Set `PRIVATE_KEY` in `.env`. Leave `RPC_URL` at its default.
3. Run `npm start`.

The script sends four transactions: two approvals, the deposit, and the withdrawal request. On the fork they used about 436,000 gas in total. The default deposit is 0.000001 LBTC. Change it with `DEPOSIT_AMOUNT`.

Before sending anything, the script checks that deposits and withdrawals are open and that the wallet holds enough LBTC and some ETH. A run that would fail stops there and spends no gas.

## Sample output

From a fork run on 12 December 2026.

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

The vault's on-chain name is "Lombard BTC Vault". "Lombard DeFi Vault" is the label in Veda's app. On mainnet the output also ends with Etherscan links for the deposit and the withdrawal request.

`Balance final` is the share balance. It reaches zero when the request lands. The LBTC arrives later from the solver.

## Limits

- The script does not wait for the solver's payout or cancel a request with `cancelOnChainWithdraw`.
- It does not deposit from Base or BNB Chain.
- The page has been run on mainnet with MetaMask. The command-line flow is verified on a mainnet fork and has not been run with real funds.
- The solver's payout of the queued withdrawal is outside the script and is not shown here.
- TypeScript is pinned to v5. The current `ts-node` does not run on TypeScript 7.
