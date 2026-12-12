import "dotenv/config";
import { JsonRpcProvider, NonceManager, Signer, Wallet, formatUnits, parseUnits } from "ethers";
import { DECIMALS } from "./config";
import { fundedForkWallet, isLocalFork } from "./fork";
import { getVaultMetadata } from "./metadata";
import { Tx, contracts, depositTxs, withdrawRequestId, withdrawTxs } from "./vault";

const RPC_URL = process.env.RPC_URL ?? "https://ethereum-rpc.publicnode.com";
const DEPOSIT_AMOUNT = process.env.DEPOSIT_AMOUNT ?? "0.000001"; // in LBTC
const FORK = process.argv.includes("--fork");
const INFO_ONLY = process.argv.includes("--info");

const fmt = (value: bigint) => Number(formatUnits(value, DECIMALS)).toFixed(6);

async function getSigner(provider: JsonRpcProvider, amount: bigint): Promise<Signer> {
  if (FORK) {
    if (!(await isLocalFork(provider))) throw new Error("--fork needs RPC_URL to point at a local Anvil fork.");
    return fundedForkWallet(provider, amount);
  }
  if (!process.env.PRIVATE_KEY) throw new Error("Set PRIVATE_KEY in .env, or use --fork or --info.");
  return new Wallet(process.env.PRIVATE_KEY, provider);
}

// Sends the transactions in order and returns the last receipt.
async function send(signer: Signer, txs: Tx[]) {
  let receipt;
  for (const tx of txs) {
    const sent = await signer.sendTransaction({ to: tx.to, data: tx.data });
    receipt = await sent.wait();
  }
  return receipt!;
}

async function main() {
  const provider = new JsonRpcProvider(RPC_URL);
  const { chainId } = await provider.getNetwork();
  if (chainId !== 1n) throw new Error(`Expected Ethereum mainnet, got chain ${chainId}.`);

  const meta = await getVaultMetadata(provider);
  const tvl = meta.tvlUsd.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  console.log(`Vault: ${meta.name}`);
  console.log(`APY: ${meta.apy === null ? "unavailable" : (meta.apy * 100).toFixed(2) + "% (7-day)"}`);
  console.log(`TVL: ${tvl} (${meta.tvlBtc.toFixed(2)} BTC across ${meta.tvlChains.join(", ")})`);
  console.log(`Token: ${meta.symbol} (${meta.decimals} decimals)`);
  if (INFO_ONLY) return;

  const amount = parseUnits(DEPOSIT_AMOUNT, DECIMALS);
  // NonceManager keeps count locally. Public RPCs sometimes return a stale nonce right after a tx.
  const signer = new NonceManager(await getSigner(provider, amount));
  const account = await signer.getAddress();
  const vault = contracts(provider);
  const shareBalance = (): Promise<bigint> => vault.shares.balanceOf(account);
  console.log(`\nWallet: ${account}${FORK ? " (fork test wallet)" : ""}`);

  const before = await shareBalance();
  console.log(`Balance before: ${fmt(before)}`);

  console.log("Depositing...");
  const deposit = await send(signer, await depositTxs(vault, account, amount));
  const after = await shareBalance();
  console.log(`Balance after: ${fmt(after)}`);

  // Only withdraw what this run minted, so shares the wallet already held stay where they are.
  console.log("Withdrawing...");
  const withdrawal = await withdrawTxs(vault, account, after - before);
  const request = await send(signer, withdrawal.txs);
  console.log(`Balance final: ${fmt(await shareBalance())}`);

  // The shares are with the queue now. The LBTC comes later, from the solver.
  console.log(
    `Withdrawal queued: ${fmt(withdrawal.lbtcOut)} LBTC, payable after ~${withdrawal.hoursToMaturity}h, valid for ${withdrawal.daysValid} days`,
  );
  console.log(`Request ID: ${withdrawRequestId(vault, request.logs)}`);
  if (!FORK) {
    console.log(`Deposit tx:  https://etherscan.io/tx/${deposit.hash}`);
    console.log(`Withdraw tx: https://etherscan.io/tx/${request.hash}`);
  }
  console.log("✅ Complete!");
}

main().catch((err) => {
  console.error(`❌ ${err.shortMessage ?? err.message}`);
  process.exit(1);
});
