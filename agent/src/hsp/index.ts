import type { LocalAccount } from "viem";
import { env } from "../config.ts";
import { HspMcpSession, LiveHspPayer } from "./live.ts";
import { MockHspPayer } from "./mock.ts";
import type { HspMode, HspPayer } from "./types.ts";

export * from "./types.ts";

function describeConnectError(e: unknown): string {
  const msg = (e as Error)?.message ?? String(e);
  const code = (e as { code?: number })?.code;
  if (code === 403 || /\b403\b|forbidden/i.test(msg)) {
    return `HTTP 403 from ${new URL(env.HSP_MCP_URL).host} — IP allowlist pending`;
  }
  return `HSP MCP connect failed: ${msg.slice(0, 200)}`;
}

/**
 * Chooses live vs mock HSP.
 *  HSP_MODE=mock → always mock.
 *  HSP_MODE=live|auto → try to connect + listTools; on 403 (or missing tools) fall back to mock and report why.
 * Re-probes at most every HSP_PROBE_INTERVAL_SEC (guide: do not hammer a blocked endpoint).
 */
export class HspManager {
  private payer: HspPayer;
  private session?: HspMcpSession;
  reason: string;
  lastProbeAt = 0;
  tools: string[] = [];
  private probing?: Promise<void>;

  constructor(
    private readonly buyer: LocalAccount,
    private readonly log: (m: string) => void = (m) => console.log(`[hsp] ${m}`),
  ) {
    this.reason = env.HSP_MODE === "mock" ? "HSP_MODE=mock" : "not probed yet";
    this.payer = new MockHspPayer(this.reason);
  }

  get mode(): HspMode {
    return this.payer.mode;
  }
  get current(): HspPayer {
    return this.payer;
  }

  async probe(force = false): Promise<void> {
    if (env.HSP_MODE === "mock") return;
    if (this.payer.mode === "live") return;
    if (!force && Date.now() - this.lastProbeAt < env.HSP_PROBE_INTERVAL_SEC * 1000) return;
    if (this.probing) return this.probing;
    this.probing = (async () => {
      this.lastProbeAt = Date.now();
      const s = new HspMcpSession(env.HSP_MCP_URL);
      try {
        await s.connect();
        this.tools = [...s.schemas.keys()];
        const missing = s.missingTools();
        if (missing.length) {
          this.reason = `HSP MCP connected but tools missing: ${missing.join(", ")}`;
          await s.close();
          this.payer = new MockHspPayer(this.reason);
        } else {
          this.session = s;
          this.reason = `connected to ${env.HSP_MCP_URL} (${this.tools.length} tools)`;
          this.payer = new LiveHspPayer(s, this.buyer, this.log);
        }
      } catch (e) {
        this.reason = describeConnectError(e);
        await s.close().catch(() => {});
        this.payer = new MockHspPayer(this.reason);
      }
      this.log(`mode=${this.payer.mode} (${this.reason})`);
    })().finally(() => (this.probing = undefined));
    return this.probing;
  }

  /** If a live call fails at transport level (session dropped), allow a reconnect on next probe. */
  async resetLive(): Promise<void> {
    await this.session?.close();
    this.session = undefined;
    this.payer = new MockHspPayer("live session dropped; re-probing");
    this.lastProbeAt = 0;
  }
}
