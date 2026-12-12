import { Contract, JsonRpcProvider, Provider, formatUnits } from "ethers";
import {
  ACCOUNTANT_ABI,
  ADDRESSES,
  CHAINLINK_ABI,
  ERC20_ABI,
  OTHER_SHARE_CHAINS,
  VEDA_APY_URL,
} from "./config";

export type VaultMetadata = {
  name: string;
  symbol: string;
  decimals: number;
  /** 7-day trailing APY as a fraction (0.028 = 2.8%), or null if the API is unreachable. */
  apy: number | null;
  tvlUsd: number;
  tvlBtc: number;
  /** Chains whose share supply is included in the TVL figure. */
  tvlChains: string[];
};

/** APY comes from Veda's API: it is a trailing average, so it cannot be read from a single block. */
async function fetchApy(): Promise<number | null> {
  try {
    const res = await fetch(VEDA_APY_URL, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const body: any = await res.json();
    const entry = Array.isArray(body) ? body[0] : body?.Response ?? body;
    const apy = Number(Array.isArray(entry) ? entry[0]?.apy : entry?.apy);
    return Number.isFinite(apy) ? apy : null;
  } catch {
    return null;
  }
}

/** Share supply on another chain. Best effort: a slow public RPC should not break the script. */
async function supplyOn(rpc: string): Promise<bigint | null> {
  const provider = new JsonRpcProvider(rpc, undefined, { staticNetwork: true });
  try {
    const vault = new Contract(ADDRESSES.vault, ERC20_ABI, provider);
    return await Promise.race([
      vault.totalSupply() as Promise<bigint>,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 8_000)),
    ]);
  } catch {
    return null;
  } finally {
    provider.destroy();
  }
}

/**
 * TVL is computed on-chain: total share supply x share price x BTC price.
 * The accountant quotes one share in the vault's base asset (WBTC), and Chainlink prices BTC in USD.
 */
export async function getVaultMetadata(provider: Provider): Promise<VaultMetadata> {
  const vault = new Contract(ADDRESSES.vault, ERC20_ABI, provider);
  const accountant = new Contract(ADDRESSES.accountant, ACCOUNTANT_ABI, provider);
  const feed = new Contract(ADDRESSES.btcUsdFeed, CHAINLINK_ABI, provider);

  const [name, symbol, decimals, ethSupply, base, apy] = await Promise.all([
    vault.name() as Promise<string>,
    vault.symbol() as Promise<string>,
    vault.decimals().then(Number) as Promise<number>,
    vault.totalSupply() as Promise<bigint>,
    accountant.base() as Promise<string>,
    fetchApy(),
  ]);

  const [ratePerShare, round, feedDecimals, others] = await Promise.all([
    accountant.getRateInQuoteSafe(base) as Promise<bigint>,
    feed.latestRoundData(),
    feed.decimals().then(Number) as Promise<number>,
    Promise.all(OTHER_SHARE_CHAINS.map((c) => supplyOn(c.rpc))),
  ]);

  let supply = ethSupply;
  const tvlChains = ["Ethereum"];
  others.forEach((s, i) => {
    if (s !== null) {
      supply += s;
      tvlChains.push(OTHER_SHARE_CHAINS[i].name);
    }
  });

  // Base asset (WBTC) and shares both use 8 decimals, so the rate is scaled by 10^decimals.
  const tvlBtc = Number(formatUnits((supply * ratePerShare) / 10n ** BigInt(decimals), decimals));
  const btcUsd = Number(formatUnits(round.answer as bigint, feedDecimals));

  return { name, symbol, decimals, apy, tvlBtc, tvlUsd: tvlBtc * btcUsd, tvlChains };
}
