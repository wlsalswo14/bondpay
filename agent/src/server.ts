import { Hono } from "hono";
import { cors } from "hono/cors";
import { serve, type HttpBindings } from "@hono/node-server";
import { z } from "zod";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { BONDPAY_ROOT, env, MERCHANT_NAME } from "./config.ts";
import { SCENARIOS, Store } from "./db.ts";
import { createAppFromEnv, type BondPayApp } from "./app.ts";
import { checkSharedAbi } from "./abi.ts";
import { startKeeper } from "./keeper.ts";

const WEB_DIST = process.env.WEB_DIST ?? resolve(BONDPAY_ROOT, "web", "dist");
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
};

const RunBody = z.object({ scenario: z.enum(SCENARIOS as [string, ...string[]]) });

function clientIp(c: { req: { header: (n: string) => string | undefined }; env: HttpBindings }): string {
  const remote = c.env?.incoming?.socket?.remoteAddress ?? "unknown";
  const loopback = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
  if (env.TRUST_PROXY || loopback) {
    const h = c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
    if (h) return h;
  }
  return remote;
}

export function buildServer(app: BondPayApp, store: Store) {
  const api = new Hono<{ Bindings: HttpBindings }>();
  api.use("*", cors({ origin: "*", allowMethods: ["GET", "POST", "OPTIONS"], allowHeaders: ["content-type"] }));

  api.get("/api", (c) => c.json({ service: "BondPay agent API", merchantName: MERCHANT_NAME, endpoints: ["/api/status", "/api/run", "/api/run/:id", "/api/ledger"] }));
  api.get("/api/health", (c) => c.json({ ok: true }));

  api.get("/api/status", async (c) => {
    try {
      return c.json(await app.status());
    } catch (e) {
      return c.json({ error: "status_unavailable", detail: (e as Error).message.slice(0, 300) }, 503);
    }
  });

  api.post("/api/run", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      body = {};
    }
    const parsed = RunBody.safeParse(body);
    if (!parsed.success) return c.json({ error: "scenario must be one of honest|spoof|ghost|inject" }, 400);

    const ip = clientIp(c);
    const day = store.countRunsSince(Date.now() - 24 * 3600_000);
    if (day >= env.DAILY_CAP) {
      return c.json({ error: "daily_cap", replay: true, detail: "Daily live-run cap reached — showing recorded real runs instead." }, 429);
    }
    const last = store.lastRunByIp(ip);
    const wait = last ? env.PER_IP_INTERVAL_SEC * 1000 - (Date.now() - last) : 0;
    if (wait > 0) {
      c.header("Retry-After", String(Math.ceil(wait / 1000)));
      return c.json({ error: "rate_limited", replay: false, retryAfterSec: Math.ceil(wait / 1000) }, 429);
    }
    if (app.queued >= 3) return c.json({ error: "busy", replay: true, detail: "Several runs are already queued." }, 429);
    const run = app.startRun(parsed.data.scenario as never, ip);
    return c.json({ runId: run.runId, queued: app.queued });
  });

  api.get("/api/run/:id", (c) => {
    const run = store.getRun(c.req.param("id"));
    if (!run) return c.json({ error: "not_found" }, 404);
    const { error, ...rest } = run;
    return c.json({ ...rest, ...(error ? { error } : {}) });
  });

  api.get("/api/ledger", (c) => c.json(store.ledger(Number(c.req.query("limit") ?? 200))));
  api.all("/api/*", (c) => c.json({ error: "not_found" }, 404));

  // Static web app (bondpay/web/dist) at "/", SPA fallback to index.html.
  const dist = resolve(WEB_DIST);
  api.get("*", (c) => {
    if (!existsSync(resolve(dist, "index.html"))) {
      return c.text("BondPay API is running. Web app not built yet: cd ../web && npm run build (or npm run demo).", 200);
    }
    const rel = decodeURIComponent(new URL(c.req.url).pathname).replace(/^\/+/, "");
    let file = resolve(dist, rel || "index.html");
    if (!file.startsWith(dist + sep) && file !== dist) file = resolve(dist, "index.html");
    if (!existsSync(file) || statSync(file).isDirectory()) file = resolve(dist, "index.html");
    const type = MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
    const cache = file.includes(`${sep}assets${sep}`) ? "public, max-age=31536000, immutable" : "no-cache";
    return c.body(readFileSync(file), 200, { "content-type": type, "cache-control": cache });
  });

  return api;
}

export async function main() {
  for (const n of ["BondVault", "OracleGuard", "MockAggregator"] as const) {
    const r = checkSharedAbi(n);
    console.log(`[abi] ${n}: ${r.present ? (r.missing.length ? `shared JSON missing ${r.missing.join(", ")}` : "using shared/abi JSON") : "shared JSON absent, using local typed ABI"}`);
  }
  const store = new Store();
  const stale = store.failStaleRuns();
  if (stale) console.log(`[db] marked ${stale} interrupted run(s) as failed`);
  const { app, hsp, deployment } = await createAppFromEnv(store);
  await hsp.probe(true);
  if (env.HSP_MODE !== "mock" && env.HSP_PROBE_INTERVAL_SEC > 0) {
    setInterval(() => void hsp.probe(), env.HSP_PROBE_INTERVAL_SEC * 1000).unref();
  }
  if (env.KEEPER_IN_SERVER && deployment) startKeeper(deployment);

  const api = buildServer(app, store);
  serve({ fetch: api.fetch, port: env.PORT }, (info) => {
    console.log(`[api] BondPay agent on http://localhost:${info.port} · chain ${env.CHAIN_ID} · vault ${deployment?.BondVault ?? env.VAULT_ADDRESS} · HSP ${hsp.mode} (${hsp.reason}) · merchant_name=${MERCHANT_NAME}`);
  });
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, "/")}` || process.argv[1]?.endsWith("server.ts")) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
