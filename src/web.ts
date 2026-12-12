// A small local UI for the same vault logic the CLI uses. It has two modes.
//
// Wallet mode (default): the browser connects MetaMask. This server only reads the chain and
// builds unsigned transactions; the wallet signs and sends them. No key ever reaches this process.
//
// Fork mode (when RPC_URL is a local Anvil fork): the server creates a throwaway funded wallet
// and signs with it, so the flow can be tried with no key and no funds.
import "dotenv/config";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JsonRpcProvider, NonceManager, formatUnits, getAddress, parseUnits } from "ethers";
import { ADDRESSES } from "./config";
import { fundedForkWallet, isLocalFork } from "./fork";
import { getVaultMetadata, VaultMetadata } from "./metadata";
import {
  VaultClient,
  connect,
  connectReadOnly,
  deposit,
  lbtcBalance,
  nextDepositTx,
  nextWithdrawTx,
  preflight,
  requestIdFromLogs,
  requestWithdraw,
  shareBalance,
} from "./vault";

const RPC_URL = process.env.RPC_URL ?? "https://ethereum-rpc.publicnode.com";
const PORT = Number(process.env.PORT ?? 3000);
/** Set UI_MODE=wallet to use wallet mode even on a fork (for testing the wallet flow). */
const FORCE_WALLET_MODE = process.env.UI_MODE === "wallet";
/** LBTC written into the test wallet in fork mode. */
const TEST_FUNDS = "0.001";
const LBTC_DECIMALS = 8;

const provider = new JsonRpcProvider(RPC_URL);
let meta: VaultMetadata | null = null;
let forkVault: VaultClient | null = null;
let lastDepositBlock: number | undefined;

const units = (value: bigint, decimals: number) => formatUnits(value, decimals);

async function getMeta(): Promise<VaultMetadata> {
  return (meta ??= await getVaultMetadata(provider));
}

async function getMode(): Promise<"fork" | "wallet"> {
  return !FORCE_WALLET_MODE && (await isLocalFork(provider)) ? "fork" : "wallet";
}

async function balances(v: VaultClient) {
  const m = await getMeta();
  const [lbtc, shares, eth] = await Promise.all([lbtcBalance(v), shareBalance(v), provider.getBalance(v.account)]);
  return { lbtc: units(lbtc, LBTC_DECIMALS), shares: units(shares, m.decimals), eth: units(eth, 18) };
}

/** A read-only client for the browser wallet's address. Rejects anything that is not an address. */
function walletClient(account: unknown): VaultClient {
  return connectReadOnly(provider, getAddress(String(account)));
}

function requireForkVault(): VaultClient {
  if (!forkVault) throw new Error("Create a test wallet first.");
  return forkVault;
}

type Handler = (body: any, query: URLSearchParams) => Promise<unknown>;

const routes: Record<string, Handler> = {
  "GET /api/info": async () => {
    meta = await getVaultMetadata(provider);
    const { chainId } = await provider.getNetwork();
    return { ...meta, mode: await getMode(), chainId: Number(chainId), addresses: ADDRESSES };
  },

  // ---- Wallet mode: read, and build unsigned transactions for the browser wallet to sign ----

  "GET /api/balances": async (_body, query) => {
    const v = walletClient(query.get("account"));
    return { account: v.account, balances: await balances(v) };
  },

  "POST /api/build": async (body) => {
    const m = await getMeta();
    const v = walletClient(body.account);
    if (body.action === "deposit") {
      const amount = parseUnits(String(body.amount ?? ""), LBTC_DECIMALS);
      if (amount <= 0n) throw new Error("Enter an amount greater than zero.");
      await preflight(v, amount);
      return { tx: await nextDepositTx(v, amount, m.decimals) };
    }
    if (body.action === "withdraw") {
      const shares = parseUnits(String(body.shares ?? ""), m.decimals);
      const next = await nextWithdrawTx(v, shares);
      return {
        tx: next.tx,
        lbtcOut: units(next.lbtcOut, LBTC_DECIMALS),
        hoursToMaturity: next.secondsToMaturity / 3600,
        daysValid: next.secondsToDeadline / 86_400,
      };
    }
    throw new Error("Unknown action.");
  },

  "GET /api/receipt": async (_body, query) => {
    const hash = String(query.get("hash") ?? "");
    if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error("Not a transaction hash.");
    const receipt = await provider.getTransactionReceipt(hash);
    if (!receipt) return { status: "pending" };
    return {
      status: receipt.status === 1 ? "success" : "reverted",
      gasUsed: receipt.gasUsed.toString(),
      requestId: requestIdFromLogs(connectReadOnly(provider, receipt.from), receipt.logs),
    };
  },

  // ---- Fork mode: the server holds a throwaway wallet and signs with it ----

  "POST /api/wallet": async () => {
    if ((await getMode()) !== "fork") throw new Error("Test wallets exist only on a local Anvil fork.");
    const wallet = await fundedForkWallet(provider, parseUnits(TEST_FUNDS, LBTC_DECIMALS));
    forkVault = await connect(new NonceManager(wallet));
    lastDepositBlock = undefined;
    return { account: forkVault.account, balances: await balances(forkVault) };
  },

  "POST /api/deposit": async (body) => {
    const v = requireForkVault();
    const m = await getMeta();
    const amount = parseUnits(String(body.amount ?? ""), LBTC_DECIMALS);
    if (amount <= 0n) throw new Error("Enter an amount greater than zero.");
    await preflight(v, amount);
    const before = await shareBalance(v);
    const result = await deposit(v, amount, m.decimals);
    lastDepositBlock = result.blockNumber;
    const minted = (await shareBalance(v)) - before;
    return {
      txHash: result.txHash,
      gasUsed: result.gasUsed.toString(),
      minted: units(minted, m.decimals),
      balances: await balances(v),
    };
  },

  "POST /api/withdraw": async () => {
    const v = requireForkVault();
    const m = await getMeta();
    const shares = await shareBalance(v);
    if (shares === 0n) throw new Error("No vault shares to withdraw. Deposit first.");
    const request = await requestWithdraw(v, shares, lastDepositBlock);
    return {
      txHash: request.txHash,
      gasUsed: request.gasUsed.toString(),
      requestId: request.requestId,
      shares: units(shares, m.decimals),
      lbtcOut: units(request.lbtcOut, LBTC_DECIMALS),
      hoursToMaturity: request.secondsToMaturity / 3600,
      daysValid: request.secondsToDeadline / 86_400,
      balances: await balances(v),
    };
  },
};

function readBody(req: IncomingMessage): Promise<any> {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); } });
  });
}

function send(res: ServerResponse, status: number, body: unknown, type = "application/json") {
  res.writeHead(status, { "content-type": type });
  res.end(type === "application/json" ? JSON.stringify(body) : (body as string));
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const key = `${req.method} ${url.pathname}`;
  if (key === "GET /") return send(res, 200, readFileSync(join(__dirname, "..", "web", "index.html"), "utf8"), "text/html");
  const handler = routes[key];
  if (!handler) return send(res, 404, { error: "Not found" });
  try {
    send(res, 200, await handler(await readBody(req), url.searchParams));
  } catch (err: any) {
    send(res, 400, { error: err?.shortMessage ?? err?.message ?? String(err) });
  }
}).listen(PORT, "127.0.0.1", async () => {
  console.log(`Vault UI on http://127.0.0.1:${PORT} (RPC: ${RPC_URL})`);
  try {
    console.log((await getMode()) === "fork" ? "Fork mode: test wallet, no real funds." : "Wallet mode: connect MetaMask. Transactions are real.");
  } catch (err: any) {
    console.error(`Could not reach the RPC: ${err?.shortMessage ?? err?.message}`);
  }
});
