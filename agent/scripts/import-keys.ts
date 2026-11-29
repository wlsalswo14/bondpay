/**
 * Copies the funded testnet wallets from bondpay/contracts/.env (gitignored) into agent/.env (gitignored).
 * DEPLOYER_PK becomes KEEPER_PK (it owns the testnet MockAggregators). Prints addresses only.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { privateKeyToAddress } from "viem/accounts";
import { BONDPAY_ROOT } from "../src/config.ts";
import { setEnvVar } from "./envfile.ts";

const src = resolve(BONDPAY_ROOT, "contracts", ".env");
if (!existsSync(src)) {
  console.error(`missing ${src}`);
  process.exit(1);
}
const vars = Object.fromEntries(
  readFileSync(src, "utf8")
    .split(/\r?\n/)
    .map((l) => l.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/))
    .filter(Boolean)
    .map((m) => [m![1], m![2]!.replace(/^["']|["']$/g, "")]),
) as Record<string, string>;

const map: [string, string][] = [
  ["BUYER_PK", "BUYER_PK"],
  ["SELLER_PK", "SELLER_PK"],
  ["DEPLOYER_PK", "KEEPER_PK"],
];
for (const [from, to] of map) {
  const v = vars[from];
  if (!v || !/^0x[0-9a-fA-F]{64}$/.test(v)) {
    console.log(`${from}: not found`);
    continue;
  }
  setEnvVar(to, v, true);
  console.log(`${to} ← contracts/.env ${from} → ${privateKeyToAddress(v as `0x${string}`)}`);
}
