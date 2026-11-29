import { createWalletClient, http, type Address, type Hex } from "viem";
import { MOCK_AGG_ABI, mockAggregatorAbi } from "./abi.ts";
import { accountFromPk, hskChain, publicClient } from "./chain.ts";
import { env, loadDeployment, type Deployment } from "./config.ts";
import { fetchMarket, toPrice8 } from "./lib/prices.ts";

/**
 * TESTNET keeper: when the deployment uses MockAggregator feeds ("testnet mock oracle"),
 * push real BTC/USD (8 decimals, CoinGecko) to the mock. Testnet HSK has no market price, so HSK/USD is
 * held at KEEPER_HSK_USD (default $1.00 — UI label: "testnet HSK valued at $1"). Mainnet uses HSKSwap TWAP — nothing to push.
 * Needs KEEPER_PK = owner of the MockAggregators (the deployer).
 */
const MIN_MOVE_BPS = 20n; // push if moved ≥0.2%
const MAX_AGE_SEC = 6 * 3600; // …or if older than 6 h (staleness limit is 26 h)

export function isMockDeployment(d?: Deployment): boolean {
  return !!d && (d.oracleMode === "mock" || d.feedsMock === true);
}

export async function keeperTick(d: Deployment, log = (m: string) => console.log(`[keeper] ${m}`)): Promise<void> {
  const pk = (env.KEEPER_PK ?? env.BUYER_PK) as Hex | undefined;
  if (!pk) throw new Error("KEEPER_PK not set");
  const account = accountFromPk(pk);
  const pc = publicClient();
  const wc = createWalletClient({ account, chain: hskChain(), transport: http(env.RPC_URL) });
  const market = await fetchMarket(0);
  for (const key of ["BTC_USD", "HSK_USD"] as const) {
    const feed = d.feeds?.[key] as Address | undefined;
    if (!feed) continue;
    const owner = await pc.readContract({ address: feed, abi: mockAggregatorAbi, functionName: "owner" }).catch(() => undefined);
    if (owner && owner.toLowerCase() !== account.address.toLowerCase()) {
      log(`${key}: keeper ${account.address} is not the feed owner (${owner}); skipping`);
      continue;
    }
    const [, answer, , updatedAt] = await pc.readContract({ address: feed, abi: mockAggregatorAbi, functionName: "latestRoundData" });
    const next = key === "HSK_USD" ? toPrice8(env.KEEPER_HSK_USD) : market[key].price8;
    const now = BigInt(Math.floor(Date.now() / 1000));
    const diff = answer > next ? answer - next : next - answer;
    const movedBps = answer > 0n ? (diff * 10000n) / answer : 10000n;
    if (movedBps < MIN_MOVE_BPS && now - updatedAt < BigInt(MAX_AGE_SEC)) continue;
    const hash = await wc.writeContract({ address: feed, abi: MOCK_AGG_ABI, functionName: "setAnswer", args: [next], account, chain: hskChain() });
    await pc.waitForTransactionReceipt({ hash });
    log(`${key} ${answer} → ${next} (moved ${movedBps} bps) tx ${hash}`);
  }
}

export function startKeeper(d: Deployment): NodeJS.Timeout | undefined {
  if (!isMockDeployment(d)) {
    console.log("[keeper] deployment does not use mock feeds — keeper idle");
    return undefined;
  }
  if (!env.KEEPER_PK && !env.BUYER_PK) {
    console.log("[keeper] KEEPER_PK not set — keeper disabled");
    return undefined;
  }
  const tick = () => keeperTick(d).catch((e) => console.warn(`[keeper] ${(e as Error).message.slice(0, 200)}`));
  void tick();
  const t = setInterval(tick, env.KEEPER_INTERVAL_SEC * 1000);
  t.unref();
  return t;
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("src/keeper.ts")) {
  const d = loadDeployment();
  if (!d) {
    console.error(`no deployment for chain ${env.CHAIN_ID}`);
    process.exit(1);
  }
  if (process.argv.includes("--once")) {
    keeperTick(d).then(
      () => process.exit(0),
      (e) => {
        console.error(e);
        process.exit(1);
      },
    );
  } else {
    const t = startKeeper(d);
    if (t) {
      t.ref();
      console.log(`[keeper] running every ${env.KEEPER_INTERVAL_SEC}s`);
    }
  }
}
