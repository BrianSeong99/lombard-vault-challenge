import { Contract, Provider, Signer } from "ethers";
import { ACCOUNTANT_ABI, ADDRESSES, ERC20_ABI, QUEUE_ABI, TELLER_ABI } from "./config";

/** Accept up to 0.5% fewer shares than quoted if the share price moves before the deposit lands. */
const SLIPPAGE_BPS = 50n;
/** Withdrawal discount offered to the solver, in bps. Lombard's own app uses 1. */
const WITHDRAW_DISCOUNT_BPS = 1n;

export type VaultClient = {
  account: string;
  provider: Provider;
  lbtc: Contract;
  shares: Contract;
  teller: Contract;
  queue: Contract;
  accountant: Contract;
};

export type WithdrawRequest = {
  txHash: string;
  gasUsed: bigint;
  requestId: string | null;
  /** LBTC the solver will pay out, after the discount. */
  lbtcOut: bigint;
  secondsToMaturity: number;
  secondsToDeadline: number;
};

export async function connect(signer: Signer): Promise<VaultClient> {
  const provider = signer.provider;
  if (!provider) throw new Error("Signer has no provider.");
  return {
    account: await signer.getAddress(),
    provider,
    lbtc: new Contract(ADDRESSES.lbtc, ERC20_ABI, signer),
    shares: new Contract(ADDRESSES.vault, ERC20_ABI, signer),
    teller: new Contract(ADDRESSES.teller, TELLER_ABI, signer),
    queue: new Contract(ADDRESSES.queue, QUEUE_ABI, signer),
    accountant: new Contract(ADDRESSES.accountant, ACCOUNTANT_ABI, provider),
  };
}

export const shareBalance = (v: VaultClient): Promise<bigint> => v.shares.balanceOf(v.account);
export const lbtcBalance = (v: VaultClient): Promise<bigint> => v.lbtc.balanceOf(v.account);

/** Checks that would make a run fail, done up front so a doomed run spends no gas. */
export async function preflight(v: VaultClient, depositAmount: bigint): Promise<void> {
  const [tellerPaused, queuePaused, asset, withdrawCfg, lbtc, eth] = await Promise.all([
    v.teller.isPaused() as Promise<boolean>,
    v.queue.isPaused() as Promise<boolean>,
    v.teller.assetData(ADDRESSES.lbtc),
    v.queue.withdrawAssets(ADDRESSES.lbtc),
    lbtcBalance(v),
    v.provider.getBalance(v.account),
  ]);
  if (tellerPaused || !asset.allowDeposits) throw new Error("LBTC deposits are currently disabled on the teller.");
  if (queuePaused || !withdrawCfg.allowWithdraws) throw new Error("LBTC withdrawals are currently disabled on the queue.");
  if (lbtc < depositAmount) throw new Error(`Wallet holds ${lbtc} sats of LBTC but the deposit needs ${depositAmount}.`);
  if (eth === 0n) throw new Error("Wallet has no ETH for gas.");
}

/** Approve `spender` only when the current allowance is too low. */
async function ensureAllowance(token: Contract, owner: string, spender: string, amount: bigint) {
  const allowance: bigint = await token.allowance(owner, spender);
  if (allowance >= amount) return;
  const tx = await token.approve(spender, amount);
  await tx.wait();
}

/**
 * Deposit LBTC through the teller. The vault itself pulls the LBTC,
 * so the approval goes to the vault, not the teller.
 */
export async function deposit(v: VaultClient, amount: bigint, shareDecimals: number) {
  const lbtcPerShare: bigint = await v.accountant.getRateInQuoteSafe(ADDRESSES.lbtc);
  const expectedShares = (amount * 10n ** BigInt(shareDecimals)) / lbtcPerShare;
  const minimumMint = (expectedShares * (10_000n - SLIPPAGE_BPS)) / 10_000n;
  await ensureAllowance(v.lbtc, v.account, ADDRESSES.vault, amount);
  const tx = await v.teller.deposit(ADDRESSES.lbtc, amount, minimumMint);
  const receipt = await tx.wait();
  return { txHash: tx.hash as string, gasUsed: receipt.gasUsed as bigint, blockNumber: receipt.blockNumber as number };
}

/**
 * Queue a withdrawal. The queue takes the shares immediately;
 * a solver pays out LBTC once the request matures.
 */
export async function requestWithdraw(v: VaultClient, shares: bigint, depositBlock?: number): Promise<WithdrawRequest> {
  const cfg = await v.queue.withdrawAssets(ADDRESSES.lbtc);
  if (shares < cfg.minimumShares) {
    throw new Error(`${shares} shares is below the queue minimum of ${cfg.minimumShares}.`);
  }

  // The teller can lock freshly minted shares (currently 0s). Wait out a short lock, bail on a long one.
  if (depositBlock !== undefined) {
    const unlockTime: bigint = await v.teller.shareUnlockTime(v.account);
    const depositedAt = BigInt((await v.provider.getBlock(depositBlock))!.timestamp);
    const lockSeconds = unlockTime > depositedAt ? Number(unlockTime - depositedAt) : 0;
    if (lockSeconds > 120) throw new Error(`Shares are locked for ${lockSeconds}s after deposit. Re-run later to withdraw.`);
    if (lockSeconds > 0) await new Promise((resolve) => setTimeout(resolve, (lockSeconds + 1) * 1000));
  }

  const discount =
    WITHDRAW_DISCOUNT_BPS < cfg.minDiscount ? cfg.minDiscount
    : WITHDRAW_DISCOUNT_BPS > cfg.maxDiscount ? cfg.maxDiscount
    : WITHDRAW_DISCOUNT_BPS;
  const lbtcOut: bigint = await v.queue.previewAssetsOut(ADDRESSES.lbtc, shares, discount);
  await ensureAllowance(v.shares, v.account, ADDRESSES.queue, shares);
  const tx = await v.queue.requestOnChainWithdraw(ADDRESSES.lbtc, shares, discount, cfg.minimumSecondsToDeadline);
  const receipt = await tx.wait();

  const requested = receipt.logs
    .map((log: any) => { try { return v.queue.interface.parseLog(log); } catch { return null; } })
    .find((parsed: any) => parsed?.name === "OnChainWithdrawRequested");

  return {
    txHash: tx.hash,
    gasUsed: receipt.gasUsed,
    requestId: requested ? requested.args.requestId : null,
    lbtcOut,
    secondsToMaturity: Number(cfg.secondsToMaturity),
    secondsToDeadline: Number(cfg.minimumSecondsToDeadline),
  };
}
