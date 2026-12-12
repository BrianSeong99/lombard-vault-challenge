# Running the script

```sh
npm install
cp .env.example .env
npm run info
```

`npm run info` prints the vault metadata and sends nothing. It's a quick way to check that the RPC and Veda's API respond.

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

Both create a new wallet and write test ETH and LBTC into the fork's state. Every call after that goes to the real deployed contracts. The page is at http://127.0.0.1:3000.

<img src="../media/demo.gif" width="720" alt="The page on a local fork: a test wallet is created, 0.0005 LBTC is deposited, and a withdrawal is queued">

If Anvil exits with `block not found`, the public RPC dropped a request. Start it again.

## Run on mainnet with MetaMask

1. Have a little LBTC and some ETH for gas on Ethereum mainnet in MetaMask.
2. Run `npm run ui` and open http://127.0.0.1:3000.
3. Select **Connect MetaMask**, enter an amount, and select **Deposit**. Confirm the approval, then the deposit.
4. Select **Withdraw**. Confirm the approval, then the withdrawal request.

The local server only reads the chain and prepares the unsigned transactions. MetaMask signs and sends them, so no key reaches the server or the page. Each prompt shows the contract being called, and you can check it against the [contract addresses](architecture.md#contracts).

The withdrawal field fills in with the shares the deposit minted. Shares you already held stay put unless you raise the number.

## Run on mainnet from the terminal

1. Fund a wallet you use for nothing else with ETH for gas and a bit of LBTC.
2. Set `PRIVATE_KEY` in `.env`.
3. Run `npm start`.

The script sends four transactions: two approvals, the deposit, and the withdrawal request. On the fork they used about 440,000 gas in total. The default deposit is 0.000001 LBTC, and `DEPOSIT_AMOUNT` changes it.

## Sample output

From a fork run on 12 December 2026.

```
Vault: Lombard BTC Vault
APY: 2.83% (7-day)
TVL: $42,220,235 (881.68 BTC across Ethereum, Base, BNB Chain)
Token: LBTCv (8 decimals)

Wallet: 0xe14f6e8f6e10691938bACf0C65281BEe88618a10 (fork test wallet)
Balance before: 0.000000
Depositing...
Balance after: 0.000001
Withdrawing...
Balance final: 0.000000
Withdrawal queued: 0.000001 LBTC, payable after ~1h, valid for 20 days
Request ID: 0xd354ea960400bf3455d2f230e8ccf630703edc9224b9828f78ec8ebe79c40bba
✅ Complete!
```

The vault's on-chain name is "Lombard BTC Vault". "Lombard DeFi Vault" is the label in Veda's app. On mainnet the output also ends with Etherscan links for the deposit and the withdrawal request.

`Balance final` is the share balance. It goes to zero when the request lands, and the LBTC arrives later from the solver.

## Limits

- The script doesn't wait for the solver's payout, and it can't cancel a request.
- It only deposits on Ethereum, not from Base or BNB Chain.
- It only checks the wallet's balance up front. If deposits or withdrawals are paused, the transaction fails.
- I ran the page on mainnet with MetaMask. That recording is from before I simplified the code, and I've re-tested the current version on a fork. I haven't run the terminal flow with real funds.
- TypeScript is pinned to v5 because the current `ts-node` doesn't run on TypeScript 7.
