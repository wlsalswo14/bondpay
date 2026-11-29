import { test } from "node:test";
import assert from "node:assert/strict";
import { createPublicClient, http, keccak256, recoverAddress, stringToBytes, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bondVaultAbi, checkSharedAbi } from "../src/abi.ts";
import { assetKey, hashDelivery, hashQuote, signDelivery, signQuote, type Delivery, type Quote } from "../src/eip712.ts";
import { loadDeployment } from "../src/config.ts";

const pk = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"; // anvil test key #1 (public)
const account = privateKeyToAccount(pk);

const q: Quote = {
  orderId: `0x${"11".repeat(32)}`,
  agentId: 1n,
  buyer: "0x9026f76b9dD6312a7394565aC3855aFAF3108066",
  asset: assetKey("BTC/USD"),
  amountUsdCents: 5n,
  deadline: 1_800_000_045n,
};
const d: Delivery = { orderId: q.orderId, payloadHash: keccak256(stringToBytes("{}")), reportedPrice: 5_919_000_000_000n, reportedAt: 1_800_000_010n };

test("asset keys are keccak256 of the asset name", () => {
  assert.equal(assetKey("BTC/USD"), keccak256(stringToBytes("BTC/USD")));
  assert.equal(assetKey("HSK/USD"), keccak256(stringToBytes("HSK/USD")));
});

test("signatures recover to the signer", async () => {
  const vault: Address = "0x423Ad6EAEEb206Dbf1f96530FdA02B6588373c0f";
  const s1 = await signQuote(account, 133, vault, q);
  assert.equal(await recoverAddress({ hash: hashQuote(133, vault, q), signature: s1 }), account.address);
  const s2 = await signDelivery(account, 133, vault, d);
  assert.equal(await recoverAddress({ hash: hashDelivery(133, vault, d), signature: s2 }), account.address);
});

test("shared ABI JSON covers every function/event the agent uses", () => {
  for (const n of ["BondVault", "OracleGuard", "MockAggregator"] as const) {
    const r = checkSharedAbi(n);
    if (r.present) assert.deepEqual(r.missing, [], `${n} missing ${r.missing.join(",")}`);
  }
});

// Compares our off-chain digest with the deployed contract's hashQuote/hashDelivery (read-only eth_call).
for (const [chainId, rpc] of [
  [31337, "http://127.0.0.1:8545"],
  [133, "https://testnet.hsk.xyz"],
] as const) {
  test(`digests match on-chain hashQuote/hashDelivery (chain ${chainId})`, async (t) => {
    const dep = loadDeployment(chainId);
    if (!dep) return t.skip("no deployment file");
    const pc = createPublicClient({ transport: http(rpc, { timeout: 8000, retryCount: 0 }) });
    let onQ: string, onD: string;
    try {
      const id = await pc.getChainId();
      if (id !== chainId) return t.skip(`rpc reports chain ${id}`);
      onQ = await pc.readContract({ address: dep.BondVault, abi: bondVaultAbi, functionName: "hashQuote", args: [q] });
      onD = await pc.readContract({ address: dep.BondVault, abi: bondVaultAbi, functionName: "hashDelivery", args: [d] });
    } catch (e) {
      return t.skip(`rpc unavailable: ${(e as Error).message.slice(0, 80)}`);
    }
    assert.equal(onQ, hashQuote(chainId, dep.BondVault, q));
    assert.equal(onD, hashDelivery(chainId, dep.BondVault, d));
  });
}
