/**
 * One-command demo: builds bondpay/web if dist is missing or older than its sources, then starts the agent
 * server, which serves the web app at / and the API at /api. Expose it with scripts/tunnel.sh.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { BONDPAY_ROOT } from "../src/config.ts";

const web = resolve(BONDPAY_ROOT, "web");
const distIndex = resolve(web, "dist", "index.html");

function newest(dir: string): number {
  let t = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    t = Math.max(t, e.isDirectory() ? newest(p) : statSync(p).mtimeMs);
  }
  return t;
}

const srcTime = Math.max(newest(resolve(web, "src")), statSync(resolve(web, "index.html")).mtimeMs);
const needBuild = process.argv.includes("--rebuild") || !existsSync(distIndex) || statSync(distIndex).mtimeMs < srcTime;
if (needBuild) {
  console.log("[demo] building web…");
  if (!existsSync(resolve(web, "node_modules"))) spawnSync("npm", ["install"], { cwd: web, stdio: "inherit", shell: true });
  const r = spawnSync("npm", ["run", "build"], { cwd: web, stdio: "inherit", shell: true });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
const { main } = await import("../src/server.ts");
await main();
