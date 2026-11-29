import { test } from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";
import { FakeVault } from "./fakeChain.ts";
import { Store, type Scenario } from "../src/db.ts";
import { MockHspPayer } from "../src/hsp/mock.ts";
import { SIMULATED } from "../src/hsp/types.ts";
import { SignalDesk } from "../src/seller/signalDesk.ts";
import { newRun, TraderBot } from "../src/buyer/traderBot.ts";

// Public anvil test keys — never used on a real network.
const buyer = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const seller = privateKeyToAccount("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6");

function setup() {
  const vault = new FakeVault(seller.address);
  const chain = vault.chain(buyer.address, seller.address);
  const store = new Store(":memory:");
  const desk = new SignalDesk({ account: seller, reader: chain.reader, writer: chain.seller, agentId: 1n, spoofBps: 1500, priceNote: "testnet mock oracle" });
  const hsp = new MockHspPayer("test", 0);
  const bot = new TraderBot({
    chain,
    seller: desk,
    hsp: () => hsp,
    store,
    agentId: 1n,
    amountUsdCents: 5,
    asset: "BTC/USD",
    confirmBudgetMs: 1000,
    pollMs: 1,
    liveExtraDeadlineSec: 0,
    txLink: (h) => (h ? `https://testnet-explorer.hskchain.net/tx/${h}` : undefined),
    hspExplorer: () => undefined,
    sleep: async (ms) => {
      vault.time += BigInt(Math.ceil(ms / 1000));
    },
    log: () => {},
  });
  return { vault, store, bot };
}

async function run(scenario: Scenario) {
  const s = setup();
  const r = newRun(crypto.randomUUID(), scenario, "mock");
  const out = await s.bot.run(r);
  return { ...s, out };
}

test("honest → PASS, bond unlocked, HSP steps labelled simulated without tx hashes", async () => {
  const { out, vault, store } = await run("honest");
  assert.equal(out.status, "done", out.error);
  assert.equal(out.result?.verdict, "PASS");
  assert.equal(vault.agents.get(1n)!.locked, 0n);
  for (const s of out.steps.filter((x) => x.key.startsWith("hsp_"))) {
    assert.ok(s.detail?.startsWith(SIMULATED), `${s.key}: ${s.detail}`);
    assert.equal(s.txHash, undefined, `${s.key} must not carry a tx hash in mock mode`);
  }
  const row = store.ledger()[0]!;
  assert.equal(row.hspMode, "mock");
  assert.equal(row.verdict, "PASS");
  assert.equal(row.hspTxHash, undefined);
  assert.ok(row.bindTx && row.deliverTx && row.settleTx);
});

test("spoof (+15%) → SLASHED_PRICE, buyer receives the locked HSK", async () => {
  const { out, vault } = await run("spoof");
  assert.equal(out.result?.verdict, "SLASHED_PRICE", out.error);
  assert.equal(out.result?.deviationBps, 1500);
  const lock = vault.lockFor(5n);
  assert.equal(vault.balances.get(buyer.address.toLowerCase()), lock);
  assert.equal(out.result?.compensationHsk, "0.06");
});

test("ghost → deliver skipped, claimTimeout after deadline → SLASHED_TIMEOUT", async () => {
  const { out } = await run("ghost");
  assert.equal(out.result?.verdict, "SLASHED_TIMEOUT", out.error);
  assert.equal(out.steps.find((s) => s.key === "deliver")!.status, "skipped");
  assert.equal(out.steps.find((s) => s.key === "firewall")!.status, "skipped");
});

test("inject → firewall blocks + strike on-chain, price still settles (Passed), verdict BLOCKED_INJECTION", async () => {
  const { out, vault } = await run("inject");
  assert.equal(out.result?.verdict, "BLOCKED_INJECTION", out.error);
  assert.equal(out.result?.onchainOutcome, "Passed");
  assert.equal(vault.agents.get(1n)!.strikes, 1n);
  const fw = out.steps.find((s) => s.key === "firewall")!;
  assert.equal(fw.status, "failed");
  assert.ok(fw.txHash);
});

test("payment failure after bind → seller answers UNPAID, order settles, bond lock released", async () => {
  const s = setup();
  const failing = new MockHspPayer("test", 0);
  failing.query = async () => ({ status: "payment-failed", statusReason: "test failure" });
  // Force live-like confirm path by pretending mode is live.
  Object.defineProperty(failing, "mode", { value: "live" });
  (s.bot as any).d.hsp = () => failing;
  const out = await s.bot.run(newRun(crypto.randomUUID(), "honest", "live"));
  assert.equal(out.status, "failed");
  assert.match(out.error ?? "", /UNPAID/);
  assert.equal(s.vault.agents.get(1n)!.locked, 0n);
});
