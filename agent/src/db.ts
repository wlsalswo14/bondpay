import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DATA_DIR, env } from "./config.ts";

export type Scenario = "honest" | "spoof" | "ghost" | "inject";
export const SCENARIOS: Scenario[] = ["honest", "spoof", "ghost", "inject"];

export type StepKey = "quote" | "bind" | "hsp_order" | "hsp_sign" | "hsp_submit" | "hsp_confirm" | "deliver" | "firewall" | "settle";
export type StepStatus = "pending" | "running" | "done" | "failed" | "skipped";
export type Step = { key: StepKey; label: string; status: StepStatus; detail?: string; txHash?: string; link?: string };

export type Verdict = "PASS" | "SLASHED_PRICE" | "SLASHED_TIMEOUT" | "BLOCKED_INJECTION";
export type RunResult = {
  verdict: Verdict;
  compensationHsk?: string;
  oraclePrice?: string;
  reportedPrice?: string;
  deviationBps?: number;
  buyerHskDelta?: string;
  onchainOutcome?: "Passed" | "Slashed";
  summary?: string;
  summarySource?: "gemini" | "rules";
  firewall?: { ok: boolean; rules: string[] };
  hsp?: { mode: "live" | "mock"; paymentId?: string; status?: string; attributionVerified?: boolean; txHash?: string; explorer?: string };
};

export type Run = {
  runId: string;
  scenario: Scenario;
  orderId?: string;
  status: "running" | "done" | "failed";
  steps: Step[];
  result?: RunResult;
  error?: string;
  hspMode: "live" | "mock";
  createdAt: number;
  updatedAt: number;
};

export type LedgerRow = {
  orderId: string;
  scenario: Scenario;
  verdict: Verdict;
  hspMode: "live" | "mock";
  hspPaymentId?: string;
  hspStatus?: string;
  attributionVerified?: boolean;
  hspTxHash?: string;
  hspExplorer?: string;
  oraclePrice?: string;
  reportedPrice?: string;
  deviationBps?: number;
  compensationHsk?: string;
  bindTx: string;
  attachTx?: string;
  deliverTx?: string;
  settleTx: string;
  strikeTx?: string;
  chainId: number;
  runId?: string;
  createdAt: number;
};

export class Store {
  private db: DatabaseSync;
  constructor(path = env.DB_PATH ?? resolve(DATA_DIR, `bondpay-${env.CHAIN_ID}.sqlite`)) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY, scenario TEXT NOT NULL, status TEXT NOT NULL,
        json TEXT NOT NULL, ip TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS runs_created ON runs(created_at);
      CREATE TABLE IF NOT EXISTS ledger (
        order_id TEXT PRIMARY KEY, scenario TEXT NOT NULL, json TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS ledger_created ON ledger(created_at);
    `);
  }

  saveRun(run: Run, ip?: string): void {
    this.db
      .prepare(
        `INSERT INTO runs(run_id, scenario, status, json, ip, created_at, updated_at) VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(run_id) DO UPDATE SET status=excluded.status, json=excluded.json, updated_at=excluded.updated_at`,
      )
      .run(run.runId, run.scenario, run.status, JSON.stringify(run), ip ?? null, run.createdAt, run.updatedAt);
  }

  getRun(runId: string): Run | undefined {
    const r = this.db.prepare(`SELECT json FROM runs WHERE run_id = ?`).get(runId) as { json: string } | undefined;
    return r ? (JSON.parse(r.json) as Run) : undefined;
  }

  /** Runs left "running" by a crash/restart are marked failed so the UI never spins forever. */
  failStaleRuns(): number {
    const rows = this.db.prepare(`SELECT json FROM runs WHERE status = 'running'`).all() as { json: string }[];
    for (const row of rows) {
      const run = JSON.parse(row.json) as Run;
      run.status = "failed";
      run.error = "server restarted during run";
      run.steps = run.steps.map((s) => (s.status === "running" ? { ...s, status: "failed", detail: "interrupted by server restart" } : s));
      run.updatedAt = Date.now();
      this.saveRun(run);
    }
    return rows.length;
  }

  countRunsSince(ts: number): number {
    const r = this.db.prepare(`SELECT COUNT(*) AS n FROM runs WHERE created_at >= ?`).get(ts) as { n: number };
    return Number(r.n);
  }

  lastRunByIp(ip: string): number | undefined {
    const r = this.db.prepare(`SELECT MAX(created_at) AS t FROM runs WHERE ip = ?`).get(ip) as { t: number | null };
    return r.t ?? undefined;
  }

  upsertLedger(row: LedgerRow): void {
    this.db
      .prepare(
        `INSERT INTO ledger(order_id, scenario, json, created_at) VALUES (?,?,?,?)
         ON CONFLICT(order_id) DO UPDATE SET json=excluded.json`,
      )
      .run(row.orderId, row.scenario, JSON.stringify(row), row.createdAt);
  }

  patchLedger(orderId: string, patch: Partial<LedgerRow>): void {
    const r = this.db.prepare(`SELECT json FROM ledger WHERE order_id = ?`).get(orderId) as { json: string } | undefined;
    if (!r) return;
    this.upsertLedger({ ...(JSON.parse(r.json) as LedgerRow), ...patch });
  }

  ledger(limit = 200): LedgerRow[] {
    const rows = this.db.prepare(`SELECT json FROM ledger ORDER BY created_at DESC LIMIT ?`).all(limit) as { json: string }[];
    return rows.map((r) => JSON.parse(r.json) as LedgerRow);
  }
}
