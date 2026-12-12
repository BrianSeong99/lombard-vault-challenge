import { AbiCoder, JsonRpcProvider, Wallet, keccak256, parseEther, toBeHex } from "ethers";
import { ADDRESSES } from "./config";
import { contracts } from "./vault";

// Where OpenZeppelin's ERC20Upgradeable keeps its balances mapping (ERC-7201). LBTC uses it.
const OZ_ERC20_STORAGE = "0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00";

export async function isLocalFork(provider: JsonRpcProvider): Promise<boolean> {
  const client: string = await provider.send("web3_clientVersion", []);
  return /anvil|hardhat/i.test(client);
}

// A new wallet with test ETH and LBTC, written straight into the fork's state.
export async function fundedForkWallet(provider: JsonRpcProvider, lbtcAmount: bigint) {
  const wallet = Wallet.createRandom(provider);
  await provider.send("anvil_setBalance", [wallet.address, toBeHex(parseEther("1"))]);

  const slot = keccak256(AbiCoder.defaultAbiCoder().encode(["address", "bytes32"], [wallet.address, OZ_ERC20_STORAGE]));
  await provider.send("anvil_setStorageAt", [ADDRESSES.lbtc, slot, toBeHex(lbtcAmount, 32)]);

  const balance: bigint = await contracts(provider).lbtc.balanceOf(wallet.address);
  if (balance !== lbtcAmount) throw new Error("Couldn't fund the fork wallet. Did LBTC's storage layout change?");
  return wallet;
}
