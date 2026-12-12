// Local page for the same deposit and withdraw flow.
//
// The server only reads the chain and builds unsigned transactions. MetaMask signs them
// in the browser, so there's no key in this process. If RPC_URL is a local Anvil fork,
// the server signs with a throwaway test wallet instead, so you can try it without funds.
import "dotenv/config";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JsonRpcProvider, NonceManager, Signer, formatUnits, getAddress, parseUnits } from "ethers";
import { DECIMALS } from "./config";
import { fundedForkWallet, isLocalFork } from "./fork";
import { getVaultMetadata } from "./metadata";
import { contracts, depositTxs, withdrawRequestId, withdrawTxs } from "./vault";

const RPC_URL = process.env.RPC_URL ?? "https://ethereum-rpc.publicnode.com";
const PORT = Number(process.env.PORT ?? 3000);

const provider = new JsonRpcProvider(RPC_URL);
const vault = contracts(provider);
let testWallet: Signer | null = null; // fork only

type Handler = (body: any, query: URLSearchParams) => Promise<unknown>;

const routes: Record<string, Handler> = {
  "GET /api/info": async () => {
    const { chainId } = await provider.getNetwork();
    return { ...(await getVaultMetadata(provider)), chainId: Number(chainId), fork: await isLocalFork(provider) };
  },

  "GET /api/balances": async (_body, query) => {
    const account = getAddress(query.get("account") ?? "");
    const [lbtc, shares, eth] = await Promise.all([
      vault.lbtc.balanceOf(account),
      vault.shares.balanceOf(account),
      provider.getBalance(account),
    ]);
    return { lbtc: formatUnits(lbtc, DECIMALS), shares: formatUnits(shares, DECIMALS), eth: formatUnits(eth, 18) };
  },

  // Returns the transactions for a deposit or a withdrawal, approval first if one is needed.
  "POST /api/build": async (body) => {
    const account = getAddress(body.account);
    const amount = parseUnits(String(body.amount), DECIMALS);
    if (body.action === "deposit") return { txs: await depositTxs(vault, account, amount) };
    const w = await withdrawTxs(vault, account, amount);
    return { ...w, lbtcOut: formatUnits(w.lbtcOut, DECIMALS) };
  },

  "GET /api/receipt": async (_body, query) => {
    const receipt = await provider.getTransactionReceipt(query.get("hash") ?? "");
    if (!receipt) return { status: "pending" };
    return {
      status: receipt.status === 1 ? "success" : "reverted",
      gasUsed: receipt.gasUsed.toString(),
      requestId: withdrawRequestId(vault, receipt.logs),
    };
  },

  // The next two only work on a fork.
  "POST /api/wallet": async () => {
    if (!(await isLocalFork(provider))) throw new Error("Test wallets only exist on a local fork.");
    testWallet = new NonceManager(await fundedForkWallet(provider, parseUnits("0.001", DECIMALS)));
    return { account: await testWallet.getAddress() };
  },

  "POST /api/send": async (body) => {
    if (!testWallet) throw new Error("Create a test wallet first.");
    const sent = await testWallet.sendTransaction({ to: body.to, data: body.data });
    return { hash: sent.hash };
  },
};

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html" });
    return res.end(readFileSync(join(__dirname, "..", "web", "index.html")));
  }
  try {
    const handler = routes[`${req.method} ${url.pathname}`];
    if (!handler) throw new Error("Not found");
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const result = await handler(raw ? JSON.parse(raw) : {}, url.searchParams);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(result));
  } catch (err: any) {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: err.shortMessage ?? err.message }));
  }
}).listen(PORT, "127.0.0.1", () => console.log(`Vault page on http://127.0.0.1:${PORT} (RPC: ${RPC_URL})`));
