/** Prints demo wallet balances and agent state. */
import { createPublicClient, formatEther, http, type Address, type Hex } from "viem";
import { bondVaultAbi, erc20Abi } from "../src/abi.ts";
import { accountFromPk, publicClient } from "../src/chain.ts";
import { env, loadDeployment } from "../src/config.ts";

const pc = publicClient();
const sep = createPublicClient({ transport: http(env.HSP_PAY_RPC_URL) });
const d = loadDeployment();
const rows: [string, string | undefined][] = [
  ["BUYER", env.BUYER_PK],
  ["SELLER", env.SELLER_PK],
  ["KEEPER", env.KEEPER_PK],
];
for (const [name, pk] of rows) {
  if (!pk) continue;
  const addr = accountFromPk(pk as Hex).address;
  const hsk = await pc.getBalance({ address: addr });
  const usdc = await sep
    .readContract({ address: env.HSP_USDC_ADDRESS as Address, abi: erc20Abi, functionName: "balanceOf", args: [addr] })
    .catch(() => undefined);
  console.log(`${name.padEnd(6)} ${addr}  ${formatEther(hsk)} HSK (chain ${env.CHAIN_ID})  ${usdc !== undefined ? (Number(usdc) / 1e6).toFixed(2) : "?"} USDC (HSP pay chain)`);
}
const vault = (env.VAULT_ADDRESS ?? d?.BondVault) as Address | undefined;
if (vault) {
  const id = BigInt(env.AGENT_ID ?? d?.agentId ?? 1);
  const a = await pc.readContract({ address: vault, abi: bondVaultAbi, functionName: "agents", args: [id] }).catch(() => undefined);
  if (a) console.log(`agent ${id}: bond ${formatEther(a[5])} HSK · locked ${formatEther(a[6])} · passed ${a[7]} slashed ${a[8]} strikes ${a[9]} · maxDev ${a[3]}bps sla ${a[4]}s`);
  const comp = await pc
    .readContract({ address: vault, abi: bondVaultAbi, functionName: "quoteCompensationHsk", args: [BigInt(env.PAYMENT_CENTS)] })
    .catch(() => undefined);
  if (comp !== undefined) console.log(`lock per $${(env.PAYMENT_CENTS / 100).toFixed(2)} order: ${formatEther(comp)} HSK`);
}
