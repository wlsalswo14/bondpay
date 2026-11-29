import { createPublicClient, http, type Address, type Hex } from "viem";
import { erc20Abi, mockAggregatorAbi } from "./abi.ts";
import { accountFromPk, makeViemChain, type BondPayChain } from "./chain.ts";
import { ASSET_NAME, EXPLORER, env, loadDeployment, MERCHANT_NAME, paymentExplorer, txLink, type Deployment } from "./config.ts";
import { Store, type Run, type Scenario } from "./db.ts";
import { assetKey } from "./eip712.ts";
import { HspManager } from "./hsp/index.ts";
import type { HspPayer } from "./hsp/types.ts";
import { fetchMarket } from "./lib/prices.ts";
import { SignalDesk } from "./seller/signalDesk.ts";
import { fmtHsk, newRun, TraderBot } from "./buyer/traderBot.ts";

/** APRO mainnet feeds (EOA eth_call works; contracts get "No access") — shown as a cross-check only. */
const APRO_MAINNET = {
  BTC_USD: "0x204ED500ab56A2E19B051561258E3A45c850360F",
  HSK_USD: "0x86CE42c1b714149Dc3A7b17169EF67b5F78A224b",
} as const;

export type AppDeps = {
  chain: BondPayChain;
  store: Store;
  agentId: bigint;
  oracleMock: boolean;
  hsp: () => HspPayer;
  hspMode: () => { mode: "live" | "mock"; reason: string };
  sellerAccount: ReturnType<typeof accountFromPk>;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  payTo?: Address;
};

export class BondPayApp {
  readonly bot: TraderBot;
  readonly seller: SignalDesk;
  private queue: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private statusCache?: { at: number; value: unknown };

  constructor(readonly d: AppDeps) {
    this.seller = new SignalDesk({
      account: d.sellerAccount,
      reader: d.chain.reader,
      writer: d.chain.seller,
      agentId: d.agentId,
      spoofBps: env.SPOOF_BPS,
      priceNote: d.oracleMock ? "testnet mock oracle (keeper-fed)" : "HSKSwap 30-min TWAP",
      market: async (asset) => {
        const m = await fetchMarket();
        return { change24h: asset === "HSK/USD" ? m.HSK_USD.change24h : m.BTC_USD.change24h };
      },
    });
    this.bot = new TraderBot({
      chain: d.chain,
      seller: this.seller,
      hsp: d.hsp,
      store: d.store,
      agentId: d.agentId,
      payTo: d.payTo,
      amountUsdCents: env.PAYMENT_CENTS,
      asset: ASSET_NAME,
      confirmBudgetMs: env.HSP_CONFIRM_BUDGET_SEC * 1000,
      pollMs: d.pollMs ?? 15_000,
      liveExtraDeadlineSec: env.HSP_CONFIRM_BUDGET_SEC + 120,
      txLink,
      hspExplorer: paymentExplorer,
      sleep: d.sleep,
    });
  }

  /** Queues a run (runs execute one at a time so buyer/seller nonces never collide). */
  startRun(scenario: Scenario, ip?: string): Run {
    const run = newRun(crypto.randomUUID(), scenario, this.d.hspMode().mode);
    this.d.store.saveRun(run, ip);
    this.pending++;
    this.queue = this.queue
      .then(() => this.bot.run(run))
      .catch((e) => console.error("[app] run crashed", e))
      .finally(() => {
        this.pending--;
        this.statusCache = undefined;
      });
    return run;
  }

  get queued(): number {
    return this.pending;
  }

  /** Waits for every queued run (tests / CLI). */
  async drain(): Promise<void> {
    while (this.pending > 0) await this.queue;
  }

  async status(): Promise<unknown> {
    if (this.statusCache && Date.now() - this.statusCache.at < 8_000) {
      return { ...(this.statusCache.value as object), hspMode: this.d.hspMode().mode, hspReason: this.d.hspMode().reason, queued: this.pending };
    }
    const { chain, agentId } = this.d;
    const r = chain.reader;
    const [agent, oracleAddress, btc, hsk, buyerHsk, usdc, apro] = await Promise.all([
      r.getAgent(agentId),
      r.oracleAddress().catch(() => undefined),
      r.oraclePrice(assetKey("BTC/USD")).catch(() => undefined),
      r.oraclePrice(assetKey("HSK/USD")).catch(() => undefined),
      r.balance(chain.buyer.address).catch(() => undefined),
      usdcBalance(chain.buyer.address),
      r.chainId === 177 ? aproCrossCheck() : Promise.resolve(undefined),
    ]);
    const value = {
      chainId: r.chainId,
      explorer: EXPLORER,
      vault: r.vault,
      oracleAddress,
      hspMode: this.d.hspMode().mode,
      hspReason: this.d.hspMode().reason,
      merchantName: MERCHANT_NAME,
      paymentUsd: (env.PAYMENT_CENTS / 100).toFixed(2),
      spoofBps: env.SPOOF_BPS,
      agent: {
        id: agentId.toString(),
        name: "SignalDesk",
        operator: agent.operator,
        signer: agent.signer,
        payTo: agent.payTo,
        bondHsk: fmtHsk(agent.bond),
        lockedHsk: fmtHsk(agent.locked),
        freeHsk: fmtHsk(agent.bond - agent.locked),
        passed: Number(agent.passed),
        slashed: Number(agent.slashed),
        strikes: Number(agent.strikes),
        maxDeviationBps: agent.maxDeviationBps,
        slaSeconds: agent.slaSeconds,
        metadataURI: agent.metadataURI,
      },
      buyer: {
        name: "TraderBot",
        address: chain.buyer.address,
        hskBalance: buyerHsk !== undefined ? fmtHsk(buyerHsk) : undefined,
        usdcBalance: usdc,
      },
      oracle: {
        address: oracleAddress,
        BTC_USD: btc?.price8.toString(),
        HSK_USD: hsk?.price8.toString(),
        updatedAt: btc ? Number(btc.updatedAt) : undefined,
        mock: this.d.oracleMock,
        source: this.d.oracleMock ? "testnet mock oracle — testnet HSK valued at $1" : "HSKSwap V3 30-min TWAP",
        apro,
      },
      queued: this.pending,
    };
    this.statusCache = { at: Date.now(), value };
    return value;
  }
}

async function usdcBalance(addr: Address): Promise<string | undefined> {
  try {
    const pc = createPublicClient({ transport: http(env.HSP_PAY_RPC_URL, { timeout: 8_000 }) });
    const raw = await pc.readContract({ address: env.HSP_USDC_ADDRESS as Address, abi: erc20Abi, functionName: "balanceOf", args: [addr] });
    return (Number(raw) / 1e6).toFixed(2);
  } catch {
    return undefined;
  }
}

async function aproCrossCheck(): Promise<{ BTC_USD?: string; HSK_USD?: string } | undefined> {
  try {
    const pc = createPublicClient({ transport: http(env.RPC_URL, { timeout: 8_000 }) });
    const read = async (a: string) => {
      const [, answer] = await pc.readContract({ address: a as Address, abi: mockAggregatorAbi, functionName: "latestRoundData" });
      return answer.toString();
    };
    const [b, h] = await Promise.all([read(APRO_MAINNET.BTC_USD).catch(() => undefined), read(APRO_MAINNET.HSK_USD).catch(() => undefined)]);
    return { BTC_USD: b, HSK_USD: h };
  } catch {
    return undefined;
  }
}

/** Builds the production app from env + shared/deployments. */
export async function createAppFromEnv(store = new Store()): Promise<{ app: BondPayApp; hsp: HspManager; deployment?: Deployment }> {
  const deployment = loadDeployment();
  const vault = (env.VAULT_ADDRESS ?? deployment?.BondVault) as Address | undefined;
  if (!vault) throw new Error(`No BondVault address: set VAULT_ADDRESS or add shared/deployments/${env.CHAIN_ID}.json`);
  if (!env.BUYER_PK || !env.SELLER_PK) throw new Error("BUYER_PK and SELLER_PK are required (run `npm run wallets`)");
  const chain = makeViemChain(vault, env.BUYER_PK as Hex, env.SELLER_PK as Hex);
  const agentId = BigInt(env.AGENT_ID ?? deployment?.agentId ?? 1);
  const hsp = new HspManager(accountFromPk(env.BUYER_PK as Hex));
  const app = new BondPayApp({
    chain,
    store,
    agentId,
    oracleMock: deployment?.oracleMode === "mock" || deployment?.feedsMock === true,
    hsp: () => hsp.current,
    hspMode: () => ({ mode: hsp.mode, reason: hsp.reason }),
    sellerAccount: accountFromPk(env.SELLER_PK as Hex),
    payTo: env.HSP_PAY_TO as Address | undefined,
  });
  return { app, hsp, deployment };
}
