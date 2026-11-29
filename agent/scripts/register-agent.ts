/**
 * Registers SignalDesk as a BondPay agent and/or tops up its bond.
 *   npm run register -- --bond 0.5     AGENT_ID unset → registerAgent + depositBond, writes AGENT_ID to .env
 *                                      AGENT_ID set   → only depositBond (never re-registers)
 *   npm run register -- --new --bond 1  force a new registration
 * Operator = signer = SELLER_PK. payTo = HSP_PAY_TO or the seller address. Defaults: 500 bps, 45 s SLA.
 */
import { parseEther, formatEther, parseEventLogs, createWalletClient, http, type Hex, type Address } from "viem";
import { bondVaultAbi } from "../src/abi.ts";
import { accountFromPk, hskChain, publicClient } from "../src/chain.ts";
import { env, loadDeployment, txLink } from "../src/config.ts";
import { setEnvVar } from "./envfile.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const d = loadDeployment();
const vault = (env.VAULT_ADDRESS ?? d?.BondVault) as Address | undefined;
if (!vault) throw new Error("no vault address");
if (!env.SELLER_PK) throw new Error("SELLER_PK missing — run npm run import-keys or npm run wallets");
const seller = accountFromPk(env.SELLER_PK as Hex);
const pc = publicClient();
const wc = createWalletClient({ account: seller, chain: hskChain(), transport: http(env.RPC_URL) });

const existing = env.AGENT_ID ?? (d?.agentId !== undefined ? String(d.agentId) : undefined);
let agentId: bigint;
if (existing && !process.argv.includes("--new")) {
  agentId = BigInt(existing);
  console.log(`using existing agentId ${agentId} (no re-registration)`);
} else {
  const maxDev = Number(arg("max-deviation-bps") ?? 500);
  const sla = Number(arg("sla") ?? 45);
  const payTo = (env.HSP_PAY_TO ?? seller.address) as Address;
  const metadata = arg("metadata") ?? 'data:application/json,{"name":"SignalDesk","product":"BTC/USD HSKSwap trade signal"}';
  const hash = await wc.writeContract({ address: vault, abi: bondVaultAbi, functionName: "registerAgent", args: [seller.address, payTo, maxDev, sla, metadata], chain: hskChain(), account: seller });
  const rc = await pc.waitForTransactionReceipt({ hash });
  const ev = parseEventLogs({ abi: bondVaultAbi, logs: rc.logs, eventName: "AgentRegistered" })[0];
  agentId = ev!.args.agentId;
  console.log(`registerAgent → agentId ${agentId} · ${txLink(hash) ?? hash}`);
  setEnvVar("AGENT_ID", agentId.toString());
}
const amount = arg("bond") ?? arg("deposit");
if (amount) {
  const hash = await wc.writeContract({ address: vault, abi: bondVaultAbi, functionName: "depositBond", args: [agentId], value: parseEther(amount), chain: hskChain(), account: seller });
  await pc.waitForTransactionReceipt({ hash });
  console.log(`depositBond(${agentId}) ${amount} HSK · ${txLink(hash) ?? hash}`);
}
const a = await pc.readContract({ address: vault, abi: bondVaultAbi, functionName: "agents", args: [agentId] });
console.log(`agent ${agentId}: signer ${a[1]} payTo ${a[2]} maxDev ${a[3]}bps sla ${a[4]}s bond ${formatEther(a[5])} HSK locked ${formatEther(a[6])} HSK`);
