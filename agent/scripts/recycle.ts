/**
 * Demo-funding helper (we own both demo wallets): slashes pay the BUYER, so its surplus HSK is sent back
 * to the SELLER, and the seller tops up its bond with whatever it can spare.
 *   npm run recycle                       buyer keeps 0.05 HSK, seller keeps 0.01 HSK for gas
 *   npm run recycle -- --buyer-keep 0.08 --seller-keep 0.02
 */
import { createWalletClient, formatEther, http, parseEther, type Address, type Hex } from "viem";
import { bondVaultAbi } from "../src/abi.ts";
import { accountFromPk, hskChain, publicClient } from "../src/chain.ts";
import { env, loadDeployment, txLink } from "../src/config.ts";

function arg(name: string, def: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1]! : def;
}

const d = loadDeployment();
const vault = (env.VAULT_ADDRESS ?? d?.BondVault) as Address;
if (!env.BUYER_PK || !env.SELLER_PK) throw new Error("BUYER_PK/SELLER_PK missing");
const buyer = accountFromPk(env.BUYER_PK as Hex);
const seller = accountFromPk(env.SELLER_PK as Hex);
const agentId = BigInt(env.AGENT_ID ?? d?.agentId ?? 1);
const pc = publicClient();
const chain = hskChain();
const buyerKeep = parseEther(arg("buyer-keep", "0.05"));
const sellerKeep = parseEther(arg("seller-keep", "0.01"));

const bBal = await pc.getBalance({ address: buyer.address });
if (bBal > buyerKeep + parseEther("0.001")) {
  const amount = bBal - buyerKeep;
  const wc = createWalletClient({ account: buyer, chain, transport: http(env.RPC_URL) });
  const hash = await wc.sendTransaction({ to: seller.address, value: amount, chain, account: buyer });
  await pc.waitForTransactionReceipt({ hash });
  console.log(`buyer → seller ${formatEther(amount)} HSK · ${txLink(hash) ?? hash}`);
} else console.log(`buyer has ${formatEther(bBal)} HSK — nothing to recycle`);

const sBal = await pc.getBalance({ address: seller.address });
if (sBal > sellerKeep + parseEther("0.001")) {
  const amount = sBal - sellerKeep;
  const wc = createWalletClient({ account: seller, chain, transport: http(env.RPC_URL) });
  const hash = await wc.writeContract({ address: vault, abi: bondVaultAbi, functionName: "depositBond", args: [agentId], value: amount, chain, account: seller });
  await pc.waitForTransactionReceipt({ hash });
  console.log(`seller depositBond ${formatEther(amount)} HSK · ${txLink(hash) ?? hash}`);
} else console.log(`seller has ${formatEther(sBal)} HSK — no bond top-up`);

const a = await pc.readContract({ address: vault, abi: bondVaultAbi, functionName: "agents", args: [agentId] });
console.log(`agent ${agentId}: bond ${formatEther(a[5])} HSK · locked ${formatEther(a[6])} HSK`);
