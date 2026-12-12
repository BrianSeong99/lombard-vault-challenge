import "dotenv/config";
import { Contract, JsonRpcProvider, NonceManager, Signer, Wallet, formatUnits, parseUnits } from "ethers";
import { ADDRESSES, CHAIN_ID, ERC20_ABI } from "./config";
import { fundedForkWallet, isLocalFork } from "./fork";
import { getVaultMetadata } from "./metadata";
import { connect, deposit, preflight, requestWithdraw, shareBalance } from "./vault";

const RPC_URL = process.env.RPC_URL ?? "https://ethereum-rpc.publicnode.com";
const FORK = process.argv.includes("--fork") || process.env.FORK === "true";
const INFO_ONLY = process.argv.includes("--info");
/** Deposit size in LBTC. The default is 100 sats, matching the challenge's sample output. */
const DEPOSIT_AMOUNT = process.env.DEPOSIT_AMOUNT ?? "0.000001";

const fmt = (value: bigint, decimals: number) => Number(formatUnits(value, decimals)).toFixed(6);
const usd = (value: number) => value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

async function getSigner(provider: JsonRpcProvider, depositAmount: bigint): Promise<Signer> {
  if (FORK) {
    if (!(await isLocalFork(provider))) {
      throw new Error("--fork needs RPC_URL to point at a local Anvil fork (see README).");
    }
    return new NonceManager(await fundedForkWallet(provider, depositAmount));
  }
  if (!process.env.PRIVATE_KEY) {
    throw new Error("Set PRIVATE_KEY in .env, or run with --fork (no key needed) or --info (read only).");
  }
  // NonceManager tracks nonces locally, so back-to-back transactions never reuse one.
  return new NonceManager(new Wallet(process.env.PRIVATE_KEY, provider));
}

async function main() {
  const provider = new JsonRpcProvider(RPC_URL);
  const { chainId } = await provider.getNetwork();
  if (chainId !== CHAIN_ID) throw new Error(`Expected Ethereum mainnet (chain 1), got chain ${chainId}.`);

  // 1. Vault metadata
  const meta = await getVaultMetadata(provider);
  console.log(`Vault: ${meta.name}`);
  console.log(`APY: ${meta.apy === null ? "unavailable" : (meta.apy * 100).toFixed(2) + "% (7-day)"}`);
  console.log(`TVL: ${usd(meta.tvlUsd)} (${meta.tvlBtc.toFixed(2)} BTC across ${meta.tvlChains.join(", ")})`);
  console.log(`Token: ${meta.symbol} (${meta.decimals} decimals)`);
  if (INFO_ONLY) return;

  const lbtcDecimals = Number(await new Contract(ADDRESSES.lbtc, ERC20_ABI, provider).decimals());
  const depositAmount = parseUnits(DEPOSIT_AMOUNT, lbtcDecimals);

  const vault = await connect(await getSigner(provider, depositAmount));
  console.log(`\nWallet: ${vault.account}${FORK ? " (fork test wallet)" : ""}`);
  await preflight(vault, depositAmount);

  // 2. Balance before
  const before = await shareBalance(vault);
  console.log(`Balance before: ${fmt(before, meta.decimals)}`);

  // 3. Deposit
  console.log("Depositing...");
  const deposited = await deposit(vault, depositAmount, meta.decimals);
  const after = await shareBalance(vault);
  console.log(`Balance after: ${fmt(after, meta.decimals)}`);

  // 4. Withdraw exactly the shares this run minted, leaving any earlier position untouched.
  console.log("Withdrawing...");
  const request = await requestWithdraw(vault, after - before, deposited.blockNumber);
  console.log(`Balance final: ${fmt(await shareBalance(vault), meta.decimals)}`);

  // The queue now holds the shares. A solver pays out LBTC once the request matures.
  const hours = request.secondsToMaturity / 3600;
  const days = request.secondsToDeadline / 86_400;
  console.log(`Withdrawal queued: ${fmt(request.lbtcOut, lbtcDecimals)} LBTC, payable after ~${hours}h, valid for ${days} days`);
  if (request.requestId) console.log(`Request ID: ${request.requestId}`);
  if (!FORK) {
    console.log(`Deposit tx:  https://etherscan.io/tx/${deposited.txHash}`);
    console.log(`Withdraw tx: https://etherscan.io/tx/${request.txHash}`);
  }
  console.log("✅ Complete!");
}

main().catch((err) => {
  console.error(`❌ ${err?.shortMessage ?? err?.message ?? err}`);
  process.exit(1);
});
