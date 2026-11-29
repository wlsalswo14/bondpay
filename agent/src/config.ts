import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const here = dirname(fileURLToPath(import.meta.url));
export const AGENT_ROOT = resolve(here, "..");
export const BONDPAY_ROOT = resolve(AGENT_ROOT, "..");
export const SHARED_DIR = resolve(BONDPAY_ROOT, "shared");

/**
 * HSP team attribution label. This is the ONLY place it is defined.
 * It must be identical in create_order and query_payment(expected_merchant_name).
 */
export const MERCHANT_NAME: string = (process.env.MERCHANT_NAME ?? "").trim() || "BondPay";

const hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const optStr = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== "" ? v.trim() : undefined));

const EnvSchema = z.object({
  RPC_URL: z.string().default("https://testnet.hsk.xyz"),
  CHAIN_ID: z.coerce.number().int().default(133),
  EXPLORER_URL: optStr,
  BUYER_PK: hex32.optional(),
  SELLER_PK: hex32.optional(),
  KEEPER_PK: hex32.optional(),
  VAULT_ADDRESS: optStr,
  AGENT_ID: optStr,
  DEPLOYMENTS_PATH: optStr,
  HSP_MCP_URL: z.string().default("https://mcp-qa.hashkeymerchant.com/"),
  HSP_MODE: z.enum(["auto", "live", "mock"]).default("auto"),
  HSP_PAY_RPC_URL: z.string().default("https://ethereum-sepolia-rpc.publicnode.com"),
  HSP_NETWORK: optStr, // preferred network name from get_chain_config (e.g. "sepolia")
  HSP_COIN: z.string().default("USDC"),
  HSP_USDC_ADDRESS: z.string().default("0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"), // Sepolia Circle USDC (balance display only; payment token comes from get_chain_config)
  HSP_PAY_TO: optStr, // defaults to the agent's registered payTo
  HSP_PROBE_INTERVAL_SEC: z.coerce.number().int().default(600),
  HSP_CONFIRM_BUDGET_SEC: z.coerce.number().int().default(240),
  GEMINI_API_KEY: optStr,
  GEMINI_MODEL: z.string().default("gemini-2.5-flash"),
  PORT: z.coerce.number().int().default(8787),
  DAILY_CAP: z.coerce.number().int().default(60),
  PER_IP_INTERVAL_SEC: z.coerce.number().int().default(60),
  TRUST_PROXY: z
    .string()
    .optional()
    .transform((v) => v === "1" || v === "true"),
  DB_PATH: optStr,
  PAYMENT_CENTS: z.coerce.number().int().default(5),
  SPOOF_BPS: z.coerce.number().int().default(1500),
  KEEPER_INTERVAL_SEC: z.coerce.number().int().default(120),
  KEEPER_HSK_USD: z.coerce.number().positive().default(1),
  KEEPER_IN_SERVER: z
    .string()
    .optional()
    .transform((v) => v !== "0" && v !== "false"),
});

export type Env = z.infer<typeof EnvSchema>;
export const env: Env = EnvSchema.parse({
  ...process.env,
  PAYMENT_CENTS: process.env.PAYMENT_CENTS ?? process.env.PAYMENT_USD_CENTS,
});

export const ASSET_NAME = "BTC/USD" as const;

export function defaultExplorer(chainId: number): string {
  if (chainId === 177) return "https://hsk.blockscout.com";
  if (chainId === 133) return "https://testnet-explorer.hskchain.net"; // testnet-explorer.hsk.xyz has DNS failures
  return "";
}

export const EXPLORER = (env.EXPLORER_URL ?? defaultExplorer(env.CHAIN_ID)).replace(/\/$/, "");

export function txLink(hash?: string): string | undefined {
  if (!hash || !EXPLORER) return undefined;
  return `${EXPLORER}/tx/${hash}`;
}
export function addrLink(addr?: string): string | undefined {
  if (!addr || !EXPLORER) return undefined;
  return `${EXPLORER}/address/${addr}`;
}

/** Explorer for the HSP payment network (from get_chain_config chain id). */
export function paymentExplorer(chainId?: number): string | undefined {
  switch (chainId) {
    case 11155111:
      return "https://sepolia.etherscan.io";
    case 1:
      return "https://etherscan.io";
    case 133:
      return "https://testnet-explorer.hskchain.net";
    case 177:
      return "https://hsk.blockscout.com";
    case 8453:
      return "https://basescan.org";
    case 84532:
      return "https://sepolia.basescan.org";
    case 42161:
      return "https://arbiscan.io";
    case 421614:
      return "https://sepolia.arbiscan.io";
    case 56:
      return "https://bscscan.com";
    case 97:
      return "https://testnet.bscscan.com";
    default:
      return undefined;
  }
}

export type Deployment = {
  BondVault: `0x${string}`;
  OracleGuard: `0x${string}`;
  feeds?: { BTC_USD?: `0x${string}`; HSK_USD?: `0x${string}` };
  oracleMode?: "mock" | "twap" | "apro" | string;
  feedsMock?: boolean;
  twapWindow?: number;
  deployer?: string;
  agentId?: number | string;
  deployBlock?: number | string;
  [k: string]: unknown;
};

export function deploymentsPath(chainId = env.CHAIN_ID): string {
  return env.DEPLOYMENTS_PATH ?? resolve(SHARED_DIR, "deployments", `${chainId}.json`);
}

export function loadDeployment(chainId = env.CHAIN_ID): Deployment | undefined {
  const p = deploymentsPath(chainId);
  if (!existsSync(p)) return undefined;
  try {
    return JSON.parse(readFileSync(p, "utf8")) as Deployment;
  } catch (e) {
    console.warn(`[config] cannot parse ${p}:`, (e as Error).message);
    return undefined;
  }
}

export const DATA_DIR = resolve(AGENT_ROOT, "data");
