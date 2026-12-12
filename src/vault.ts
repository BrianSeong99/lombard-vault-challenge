import { Contract, Provider } from "ethers";
import { ACCOUNTANT_ABI, ADDRESSES, DECIMALS, ERC20_ABI, QUEUE_ABI, TELLER_ABI } from "./config";

const SLIPPAGE_BPS = 50n; // accept up to 0.5% fewer shares than quoted
const DISCOUNT_BPS = 1; // what the solver keeps for filling the withdrawal. Lombard's app uses 1.

// An unsigned transaction. The CLI signs these with a key, the page hands them to MetaMask.
export type Tx = { to: string; data: string; label: string };

export function contracts(provider: Provider) {
  return {
    lbtc: new Contract(ADDRESSES.lbtc, ERC20_ABI, provider),
    shares: new Contract(ADDRESSES.vault, ERC20_ABI, provider),
    teller: new Contract(ADDRESSES.teller, TELLER_ABI, provider),
    queue: new Contract(ADDRESSES.queue, QUEUE_ABI, provider),
    accountant: new Contract(ADDRESSES.accountant, ACCOUNTANT_ABI, provider),
  };
}
export type Vault = ReturnType<typeof contracts>;

// An approve tx, or nothing if the allowance already covers the amount.
async function approval(token: Contract, owner: string, spender: string, amount: bigint, label: string): Promise<Tx[]> {
  const allowance: bigint = await token.allowance(owner, spender);
  if (allowance >= amount) return [];
  return [{ to: token.target as string, data: token.interface.encodeFunctionData("approve", [spender, amount]), label }];
}

// Deposit LBTC through the teller. The vault is the one that pulls the LBTC,
// so the approval goes to the vault and not the teller.
export async function depositTxs(v: Vault, account: string, amount: bigint): Promise<Tx[]> {
  const balance: bigint = await v.lbtc.balanceOf(account);
  if (amount <= 0n || amount > balance) {
    throw new Error(`Can't deposit ${amount} sats of LBTC, the wallet has ${balance}.`);
  }

  const lbtcPerShare: bigint = await v.accountant.getRateInQuoteSafe(ADDRESSES.lbtc);
  const quotedShares = (amount * 10n ** BigInt(DECIMALS)) / lbtcPerShare;
  const minShares = (quotedShares * (10_000n - SLIPPAGE_BPS)) / 10_000n;

  return [
    ...(await approval(v.lbtc, account, ADDRESSES.vault, amount, "Approve the vault to pull LBTC")),
    {
      to: ADDRESSES.teller,
      data: v.teller.interface.encodeFunctionData("deposit", [ADDRESSES.lbtc, amount, minShares]),
      label: "Deposit LBTC",
    },
  ];
}

// Withdrawals aren't instant on this vault. You hand the shares to the queue and a solver
// pays out the LBTC once the request matures (1 hour for LBTC right now).
export async function withdrawTxs(v: Vault, account: string, shares: bigint) {
  const balance: bigint = await v.shares.balanceOf(account);
  if (shares <= 0n || shares > balance) {
    throw new Error(`Can't withdraw ${shares} shares, the wallet has ${balance}.`);
  }

  const rules = await v.queue.withdrawAssets(ADDRESSES.lbtc);
  const lbtcOut: bigint = await v.queue.previewAssetsOut(ADDRESSES.lbtc, shares, DISCOUNT_BPS);

  const txs: Tx[] = [
    ...(await approval(v.shares, account, ADDRESSES.queue, shares, "Approve the queue to take the shares")),
    {
      to: ADDRESSES.queue,
      data: v.queue.interface.encodeFunctionData("requestOnChainWithdraw", [
        ADDRESSES.lbtc,
        shares,
        DISCOUNT_BPS,
        rules.minimumSecondsToDeadline,
      ]),
      label: "Request the withdrawal",
    },
  ];

  return {
    txs,
    lbtcOut,
    hoursToMaturity: Number(rules.secondsToMaturity) / 3600,
    daysValid: Number(rules.minimumSecondsToDeadline) / 86_400,
  };
}

// The request ID from the queue's event, if the receipt has one.
export function withdrawRequestId(v: Vault, logs: readonly { topics: readonly string[]; data: string }[]): string | null {
  for (const log of logs) {
    const event = v.queue.interface.parseLog(log);
    if (event?.name === "OnChainWithdrawRequested") return event.args.requestId;
  }
  return null;
}
