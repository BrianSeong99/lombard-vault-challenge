import { Contract, FetchRequest, JsonRpcProvider, Provider } from "ethers";
import { ACCOUNTANT_ABI, ADDRESSES, CHAINLINK_ABI, DECIMALS, ERC20_ABI, OTHER_SHARE_CHAINS, VEDA_APY_URL } from "./config";

// APY is a 7-day average, so it has to come from Veda's API. Returns null if the API is down.
async function fetchApy(): Promise<number | null> {
  try {
    const res = await fetch(VEDA_APY_URL, { signal: AbortSignal.timeout(10_000) });
    const body: any = await res.json();
    return body.Response.apy;
  } catch {
    return null;
  }
}

// Share supply on another chain, or null if that RPC doesn't answer in time.
async function supplyOn(rpc: string): Promise<bigint | null> {
  const req = new FetchRequest(rpc);
  req.timeout = 8_000;
  const provider = new JsonRpcProvider(req, undefined, { staticNetwork: true });
  try {
    return await new Contract(ADDRESSES.vault, ERC20_ABI, provider).totalSupply();
  } catch {
    return null;
  } finally {
    provider.destroy();
  }
}

export async function getVaultMetadata(provider: Provider) {
  const vault = new Contract(ADDRESSES.vault, ERC20_ABI, provider);
  const accountant = new Contract(ADDRESSES.accountant, ACCOUNTANT_ABI, provider);
  const feed = new Contract(ADDRESSES.btcUsdFeed, CHAINLINK_ABI, provider);

  const [name, symbol, decimals, ethSupply, btcPerShare, round, apy, others] = await Promise.all([
    vault.name() as Promise<string>,
    vault.symbol() as Promise<string>,
    vault.decimals() as Promise<bigint>,
    vault.totalSupply() as Promise<bigint>,
    accountant.getRateSafe() as Promise<bigint>, // price of one share in WBTC
    feed.latestRoundData(),
    fetchApy(),
    Promise.all(OTHER_SHARE_CHAINS.map((c) => supplyOn(c.rpc))),
  ]);

  // TVL = share supply on every chain x share price x BTC price.
  let supply = ethSupply;
  const tvlChains = ["Ethereum"];
  others.forEach((s, i) => {
    if (s === null) return;
    supply += s;
    tvlChains.push(OTHER_SHARE_CHAINS[i].name);
  });

  const unit = 10 ** DECIMALS; // shares, WBTC and the Chainlink feed are all 8 decimals
  const tvlBtc = (Number(supply) / unit) * (Number(btcPerShare) / unit);
  const tvlUsd = tvlBtc * (Number(round.answer) / unit);

  return { name, symbol, decimals: Number(decimals), apy, tvlBtc, tvlUsd, tvlChains };
}
