import "dotenv/config";
import { Contract, JsonRpcProvider, NonceManager, Signer, Wallet, formatUnits, parseUnits } from "ethers";
import { ACCOUNTANT_ABI, ADDRESSES, CHAIN_ID, ERC20_ABI, QUEUE_ABI, TELLER_ABI } from "./config";
import { fundedForkWallet, isLocalFork } from "./fork";
import { getVaultMetadata } from "./metadata";

const RPC_URL = process.env.RPC_URL ?? "https://ethereum-rpc.publicnode.com";
const FORK = process.argv.includes("--fork") || process.env.FORK === "true";
const INFO_ONLY = process.argv.includes("--info");
/** Deposit size in LBTC. The default is 100 sats, matching the challenge's sample output. */
const DEPOSIT_AMOUNT = process.env.DEPOSIT_AMOUNT ?? "0.000001";
/** Accept up to 0.5% fewer shares than quoted if the share price moves before the deposit lands. */
const SLIPPAGE_BPS = 50n;
/** Withdrawal discount offered to the solver, in bps. Lombard's own app uses 1. */
const WITHDRAW_DISCOUNT_BPS = 1n;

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

/** Approve `spender` only when the current allowance is too low. */
async function ensureAllowance(token: Contract, owner: string, spender: string, amount: bigint) {
  const allowance: bigint = await token.allowance(owner, spender);
  if (allowance >= amount) return;
  const tx = await token.approve(spender, amount);
  await tx.wait();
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

  const lbtcRead = new Contract(ADDRESSES.lbtc, ERC20_ABI, provider);
  const lbtcDecimals = Number(await lbtcRead.decimals());
  const depositAmount = parseUnits(DEPOSIT_AMOUNT, lbtcDecimals);

  const signer = await getSigner(provider, depositAmount);
  const account = await signer.getAddress();
  const lbtc = new Contract(ADDRESSES.lbtc, ERC20_ABI, signer);
  const shares = new Contract(ADDRESSES.vault, ERC20_ABI, signer);
  const teller = new Contract(ADDRESSES.teller, TELLER_ABI, signer);
  const queue = new Contract(ADDRESSES.queue, QUEUE_ABI, signer);
  const accountant = new Contract(ADDRESSES.accountant, ACCOUNTANT_ABI, provider);

  console.log(`\nWallet: ${account}${FORK ? " (fork test wallet)" : ""}`);

  // Pre-flight checks, so a doomed run fails here with a clear message instead of wasting gas.
  const [tellerPaused, queuePaused, asset, withdrawCfg, lbtcBalance, ethBalance] = await Promise.all([
    teller.isPaused() as Promise<boolean>,
    queue.isPaused() as Promise<boolean>,
    teller.assetData(ADDRESSES.lbtc),
    queue.withdrawAssets(ADDRESSES.lbtc),
    lbtc.balanceOf(account) as Promise<bigint>,
    provider.getBalance(account),
  ]);
  if (tellerPaused || !asset.allowDeposits) throw new Error("LBTC deposits are currently disabled on the teller.");
  if (queuePaused || !withdrawCfg.allowWithdraws) throw new Error("LBTC withdrawals are currently disabled on the queue.");
  if (lbtcBalance < depositAmount) {
    throw new Error(`Wallet holds ${fmt(lbtcBalance, lbtcDecimals)} LBTC but the deposit needs ${DEPOSIT_AMOUNT}.`);
  }
  if (ethBalance === 0n) throw new Error("Wallet has no ETH for gas.");

  // 2. Balance before
  const before: bigint = await shares.balanceOf(account);
  console.log(`Balance before: ${fmt(before, meta.decimals)}`);

  // 3. Deposit. The vault itself pulls the LBTC, so the approval goes to the vault, not the teller.
  console.log("Depositing...");
  const lbtcPerShare: bigint = await accountant.getRateInQuoteSafe(ADDRESSES.lbtc);
  const expectedShares = (depositAmount * 10n ** BigInt(meta.decimals)) / lbtcPerShare;
  const minimumMint = (expectedShares * (10_000n - SLIPPAGE_BPS)) / 10_000n;
  await ensureAllowance(lbtc, account, ADDRESSES.vault, depositAmount);
  const depositTx = await teller.deposit(ADDRESSES.lbtc, depositAmount, minimumMint);
  const depositReceipt = await depositTx.wait();

  const after: bigint = await shares.balanceOf(account);
  console.log(`Balance after: ${fmt(after, meta.decimals)}`);

  // 4. Withdraw exactly the shares this run minted, leaving any earlier position untouched.
  console.log("Withdrawing...");
  const minted = after - before;
  if (minted < withdrawCfg.minimumShares) {
    throw new Error(`Minted ${minted} shares, below the queue minimum of ${withdrawCfg.minimumShares}.`);
  }
  // The teller can lock freshly minted shares (currently 0s). Wait out a short lock, bail on a long one.
  const unlockTime: bigint = await teller.shareUnlockTime(account);
  const depositedAt = BigInt((await provider.getBlock(depositReceipt.blockNumber))!.timestamp);
  const lockSeconds = unlockTime > depositedAt ? Number(unlockTime - depositedAt) : 0;
  if (lockSeconds > 120) {
    throw new Error(`Shares are locked for ${lockSeconds}s after deposit. Re-run later to withdraw.`);
  }
  if (lockSeconds > 0) await new Promise((resolve) => setTimeout(resolve, (lockSeconds + 1) * 1000));
  const discount =
    WITHDRAW_DISCOUNT_BPS < withdrawCfg.minDiscount ? withdrawCfg.minDiscount
    : WITHDRAW_DISCOUNT_BPS > withdrawCfg.maxDiscount ? withdrawCfg.maxDiscount
    : WITHDRAW_DISCOUNT_BPS;
  const lbtcOut: bigint = await queue.previewAssetsOut(ADDRESSES.lbtc, minted, discount);
  await ensureAllowance(shares, account, ADDRESSES.queue, minted);
  const withdrawTx = await queue.requestOnChainWithdraw(
    ADDRESSES.lbtc,
    minted,
    discount,
    withdrawCfg.minimumSecondsToDeadline,
  );
  const receipt = await withdrawTx.wait();

  const final: bigint = await shares.balanceOf(account);
  console.log(`Balance final: ${fmt(final, meta.decimals)}`);

  // The queue now holds the shares. A solver pays out LBTC once the request matures.
  const requested = receipt.logs
    .map((log: any) => { try { return queue.interface.parseLog(log); } catch { return null; } })
    .find((parsed: any) => parsed?.name === "OnChainWithdrawRequested");
  const hours = Number(withdrawCfg.secondsToMaturity) / 3600;
  const days = Number(withdrawCfg.minimumSecondsToDeadline) / 86_400;
  console.log(`Withdrawal queued: ${fmt(lbtcOut, lbtcDecimals)} LBTC, payable after ~${hours}h, valid for ${days} days`);
  if (requested) console.log(`Request ID: ${requested.args.requestId}`);
  if (!FORK) {
    console.log(`Deposit tx:  https://etherscan.io/tx/${depositTx.hash}`);
    console.log(`Withdraw tx: https://etherscan.io/tx/${withdrawTx.hash}`);
  }
  console.log("✅ Complete!");
}

main().catch((err) => {
  console.error(`❌ ${err?.shortMessage ?? err?.message ?? err}`);
  process.exit(1);
});
