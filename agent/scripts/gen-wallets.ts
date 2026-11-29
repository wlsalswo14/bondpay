/**
 * Generates demo BUYER/SELLER keys into agent/.env (gitignored) for a FRESH setup.
 * Existing keys are never overwritten. Prints addresses only.
 * For the shared testnet wallets use `npm run import-keys` instead (copies from contracts/.env).
 */
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { setEnvVar } from "./envfile.ts";
import "../src/config.ts";

for (const key of ["BUYER_PK", "SELLER_PK"] as const) {
  const existing = process.env[key];
  if (existing && /^0x[0-9a-fA-F]{64}$/.test(existing)) {
    console.log(`${key}: kept existing → ${privateKeyToAddress(existing as `0x${string}`)}`);
    continue;
  }
  const pk = generatePrivateKey();
  setEnvVar(key, pk, false);
  console.log(`${key}: generated → ${privateKeyToAddress(pk)}`);
}
console.log("\nKeys are in agent/.env (gitignored). Fund:");
console.log("  BUYER  → HSK for gas (testnet faucet https://faucet.hsk.xyz/) + Sepolia Circle USDC for HSP payments");
console.log("  SELLER → HSK for gas + bond (npm run register -- --bond <HSK>)");
