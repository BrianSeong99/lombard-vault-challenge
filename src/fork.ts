import { AbiCoder, Contract, HDNodeWallet, JsonRpcProvider, Wallet, keccak256, parseEther, toBeHex } from "ethers";
import { ADDRESSES, ERC20_ABI } from "./config";

/** ERC-7201 storage location of OpenZeppelin's ERC20Upgradeable balances mapping, which LBTC uses. */
const OZ_ERC20_STORAGE = "0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00";

export async function isLocalFork(provider: JsonRpcProvider): Promise<boolean> {
  try {
    const client: string = await provider.send("web3_clientVersion", []);
    return /anvil|hardhat/i.test(client);
  } catch {
    return false;
  }
}

/**
 * Fork mode only: returns a freshly generated wallet holding test ETH and `lbtcAmount` of LBTC.
 * Balances are written straight into the fork's state, so no real funds or keys are involved.
 */
export async function fundedForkWallet(provider: JsonRpcProvider, lbtcAmount: bigint): Promise<HDNodeWallet> {
  const wallet = Wallet.createRandom(provider);
  await provider.send("anvil_setBalance", [wallet.address, toBeHex(parseEther("1"))]);

  const slot = keccak256(
    AbiCoder.defaultAbiCoder().encode(["address", "bytes32"], [wallet.address, OZ_ERC20_STORAGE]),
  );
  await provider.send("anvil_setStorageAt", [ADDRESSES.lbtc, slot, toBeHex(lbtcAmount, 32)]);

  const lbtc = new Contract(ADDRESSES.lbtc, ERC20_ABI, provider);
  const balance: bigint = await lbtc.balanceOf(wallet.address);
  if (balance !== lbtcAmount) {
    throw new Error("Could not fund the fork wallet with LBTC (token storage layout may have changed).");
  }
  return wallet;
}
