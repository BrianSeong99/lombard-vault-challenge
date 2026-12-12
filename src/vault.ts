import { Contract, ContractRunner, Provider, Signer } from "ethers";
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

/** An unsigned transaction for a wallet to sign. `final` is false for an approval that must land first. */
export type UnsignedTx = {
  kind: "approve-lbtc" | "deposit" | "approve-shares" | "withdraw";
  to: string;
  data: string;
  description: string;
  final: boolean;
};

function client(account: string, provider: Provider, runner: ContractRunner): VaultClient {
  return {
    account,
    provider,
    lbtc: new Contract(ADDRESSES.lbtc, ERC20_ABI, runner),
    shares: new Contract(ADDRESSES.vault, ERC20_ABI, runner),
    teller: new Contract(ADDRESSES.teller, TELLER_ABI, runner),
    queue: new Contract(ADDRESSES.queue, QUEUE_ABI, runner),
    accountant: new Contract(ADDRESSES.accountant, ACCOUNTANT_ABI, provider),
  };
}

/** A client that signs and sends with `signer` (the CLI and the fork wallet). */
export async function connect(signer: Signer): Promise<VaultClient> {
  if (!signer.provider) throw new Error("Signer has no provider.");
  return client(await signer.getAddress(), signer.provider, signer);
}

/** A client that only reads and builds unsigned transactions for `account` (a browser wallet signs them). */
export function connectReadOnly(provider: Provider, account: string): VaultClient {
  return client(account, provider, provider);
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

/** Fewest shares the deposit may mint: the accountant's quote less the slippage allowance. */
async function minimumMint(v: VaultClient, amount: bigint, shareDecimals: number): Promise<bigint> {
  const lbtcPerShare: bigint = await v.accountant.getRateInQuoteSafe(ADDRESSES.lbtc);
  const expectedShares = (amount * 10n ** BigInt(shareDecimals)) / lbtcPerShare;
  return (expectedShares * (10_000n - SLIPPAGE_BPS)) / 10_000n;
}

/** The queue's current rules for LBTC, the discount to offer, and what the solver will pay. */
async function withdrawTerms(v: VaultClient, shares: bigint) {
  const cfg = await v.queue.withdrawAssets(ADDRESSES.lbtc);
  if (shares <= 0n) throw new Error("Nothing to withdraw.");
  if (shares < cfg.minimumShares) {
    throw new Error(`${shares} shares is below the queue minimum of ${cfg.minimumShares}.`);
  }
  const discount: bigint =
    WITHDRAW_DISCOUNT_BPS < cfg.minDiscount ? cfg.minDiscount
    : WITHDRAW_DISCOUNT_BPS > cfg.maxDiscount ? cfg.maxDiscount
    : WITHDRAW_DISCOUNT_BPS;
  const lbtcOut: bigint = await v.queue.previewAssetsOut(ADDRESSES.lbtc, shares, discount);
  return {
    discount,
    lbtcOut,
    secondsToMaturity: Number(cfg.secondsToMaturity),
    secondsToDeadline: Number(cfg.minimumSecondsToDeadline),
    deadline: cfg.minimumSecondsToDeadline as bigint,
  };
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
  const minMint = await minimumMint(v, amount, shareDecimals);
  await ensureAllowance(v.lbtc, v.account, ADDRESSES.vault, amount);
  const tx = await v.teller.deposit(ADDRESSES.lbtc, amount, minMint);
  const receipt = await tx.wait();
  return { txHash: tx.hash as string, gasUsed: receipt.gasUsed as bigint, blockNumber: receipt.blockNumber as number };
}

/** Request ID from a withdrawal request's event logs, or null if the event is missing. */
export function requestIdFromLogs(v: VaultClient, logs: readonly any[]): string | null {
  const requested = logs
    .map((log) => { try { return v.queue.interface.parseLog(log); } catch { return null; } })
    .find((parsed) => parsed?.name === "OnChainWithdrawRequested");
  return requested ? requested.args.requestId : null;
}

/**
 * Queue a withdrawal. The queue takes the shares immediately;
 * a solver pays out LBTC once the request matures.
 */
export async function requestWithdraw(v: VaultClient, shares: bigint, depositBlock?: number): Promise<WithdrawRequest> {
  const terms = await withdrawTerms(v, shares);

  // The teller can lock freshly minted shares (currently 0s). Wait out a short lock, bail on a long one.
  if (depositBlock !== undefined) {
    const unlockTime: bigint = await v.teller.shareUnlockTime(v.account);
    const depositedAt = BigInt((await v.provider.getBlock(depositBlock))!.timestamp);
    const lockSeconds = unlockTime > depositedAt ? Number(unlockTime - depositedAt) : 0;
    if (lockSeconds > 120) throw new Error(`Shares are locked for ${lockSeconds}s after deposit. Re-run later to withdraw.`);
    if (lockSeconds > 0) await new Promise((resolve) => setTimeout(resolve, (lockSeconds + 1) * 1000));
  }

  await ensureAllowance(v.shares, v.account, ADDRESSES.queue, shares);
  const tx = await v.queue.requestOnChainWithdraw(ADDRESSES.lbtc, shares, terms.discount, terms.deadline);
  const receipt = await tx.wait();

  return {
    txHash: tx.hash,
    gasUsed: receipt.gasUsed,
    requestId: requestIdFromLogs(v, receipt.logs),
    lbtcOut: terms.lbtcOut,
    secondsToMaturity: terms.secondsToMaturity,
    secondsToDeadline: terms.secondsToDeadline,
  };
}

/**
 * The next unsigned transaction a wallet must sign to deposit `amount`:
 * the LBTC approval if the allowance is short, otherwise the deposit itself.
 */
export async function nextDepositTx(v: VaultClient, amount: bigint, shareDecimals: number): Promise<UnsignedTx> {
  const allowance: bigint = await v.lbtc.allowance(v.account, ADDRESSES.vault);
  if (allowance < amount) {
    return {
      kind: "approve-lbtc",
      to: ADDRESSES.lbtc,
      data: v.lbtc.interface.encodeFunctionData("approve", [ADDRESSES.vault, amount]),
      description: "Approve the vault to pull LBTC",
      final: false,
    };
  }
  const minMint = await minimumMint(v, amount, shareDecimals);
  return {
    kind: "deposit",
    to: ADDRESSES.teller,
    data: v.teller.interface.encodeFunctionData("deposit", [ADDRESSES.lbtc, amount, minMint]),
    description: "Deposit LBTC through the teller",
    final: true,
  };
}

/**
 * The next unsigned transaction a wallet must sign to withdraw `shares`:
 * the share approval if the allowance is short, otherwise the withdrawal request.
 */
export async function nextWithdrawTx(v: VaultClient, shares: bigint) {
  const terms = await withdrawTerms(v, shares);
  const balance = await shareBalance(v);
  if (shares > balance) throw new Error("The wallet holds fewer shares than that.");

  const unlockTime: bigint = await v.teller.shareUnlockTime(v.account);
  const now = BigInt((await v.provider.getBlock("latest"))!.timestamp);
  if (unlockTime > now) throw new Error(`Shares are locked for another ${unlockTime - now}s. Try again after that.`);

  const allowance: bigint = await v.shares.allowance(v.account, ADDRESSES.queue);
  const tx: UnsignedTx =
    allowance < shares
      ? {
          kind: "approve-shares",
          to: ADDRESSES.vault,
          data: v.shares.interface.encodeFunctionData("approve", [ADDRESSES.queue, shares]),
          description: "Approve the queue to take the shares",
          final: false,
        }
      : {
          kind: "withdraw",
          to: ADDRESSES.queue,
          data: v.queue.interface.encodeFunctionData("requestOnChainWithdraw", [
            ADDRESSES.lbtc,
            shares,
            terms.discount,
            terms.deadline,
          ]),
          description: "Request the withdrawal on the queue",
          final: true,
        };
  return { tx, lbtcOut: terms.lbtcOut, secondsToMaturity: terms.secondsToMaturity, secondsToDeadline: terms.secondsToDeadline };
}
