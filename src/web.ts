// A small local UI for the same vault logic the CLI uses.
// Fork only: it creates a throwaway wallet on a local Anvil fork, so no real key ever reaches a browser.
// For mainnet, use the CLI (`npm start`).
import "dotenv/config";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Contract, JsonRpcProvider, NonceManager, formatUnits, parseUnits } from "ethers";
import { ADDRESSES, ERC20_ABI } from "./config";
import { fundedForkWallet, isLocalFork } from "./fork";
import { getVaultMetadata, VaultMetadata } from "./metadata";
import { VaultClient, connect, deposit, lbtcBalance, preflight, requestWithdraw, shareBalance } from "./vault";

const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const PORT = Number(process.env.PORT ?? 3000);
/** LBTC written into the test wallet on the fork. */
const TEST_FUNDS = "0.001";
const LBTC_DECIMALS = 8;

const provider = new JsonRpcProvider(RPC_URL);
let meta: VaultMetadata | null = null;
let vault: VaultClient | null = null;
let lastDepositBlock: number | undefined;

const units = (value: bigint, decimals: number) => formatUnits(value, decimals);

async function balances(v: VaultClient, m: VaultMetadata) {
  const [lbtc, shares, eth] = await Promise.all([lbtcBalance(v), shareBalance(v), provider.getBalance(v.account)]);
  return { lbtc: units(lbtc, LBTC_DECIMALS), shares: units(shares, m.decimals), eth: units(eth, 18) };
}

async function requireVault() {
  if (!vault || !meta) throw new Error("Create a test wallet first.");
  return { v: vault, m: meta };
}

const routes: Record<string, (body: any) => Promise<unknown>> = {
  "GET /api/info": async () => {
    meta = await getVaultMetadata(provider);
    return { ...meta, fork: await isLocalFork(provider), addresses: ADDRESSES };
  },

  "POST /api/wallet": async () => {
    if (!(await isLocalFork(provider))) {
      throw new Error("The UI only runs against a local Anvil fork. Use `npm start` for mainnet.");
    }
    meta ??= await getVaultMetadata(provider);
    const wallet = await fundedForkWallet(provider, parseUnits(TEST_FUNDS, LBTC_DECIMALS));
    vault = await connect(new NonceManager(wallet));
    lastDepositBlock = undefined;
    return { account: vault.account, balances: await balances(vault, meta) };
  },

  "POST /api/deposit": async (body) => {
    const { v, m } = await requireVault();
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
      balances: await balances(v, m),
    };
  },

  "POST /api/withdraw": async () => {
    const { v, m } = await requireVault();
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
      balances: await balances(v, m),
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
  const key = `${req.method} ${req.url?.split("?")[0]}`;
  if (key === "GET /") return send(res, 200, readFileSync(join(__dirname, "..", "web", "index.html"), "utf8"), "text/html");
  const handler = routes[key];
  if (!handler) return send(res, 404, { error: "Not found" });
  try {
    send(res, 200, await handler(await readBody(req)));
  } catch (err: any) {
    send(res, 400, { error: err?.shortMessage ?? err?.message ?? String(err) });
  }
}).listen(PORT, "127.0.0.1", () => {
  console.log(`Vault UI on http://127.0.0.1:${PORT} (RPC: ${RPC_URL})`);
});

// Touch the LBTC contract once at startup so a wrong RPC fails loudly in the terminal.
new Contract(ADDRESSES.lbtc, ERC20_ABI, provider).decimals().catch((err: any) => {
  console.error(`Could not reach the RPC at ${RPC_URL}: ${err?.shortMessage ?? err?.message}`);
});
