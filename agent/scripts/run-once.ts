/** Runs one scenario from the CLI against the configured chain: npm run run:once -- spoof */
import { Store } from "../src/db.ts";
import { createAppFromEnv } from "../src/app.ts";

const scenario = (process.argv[2] ?? "honest") as "honest" | "spoof" | "ghost" | "inject";
const store = new Store();
const { app, hsp } = await createAppFromEnv(store);
await hsp.probe(true);
const run = app.startRun(scenario, "cli");
let lastLine = "";
const t = setInterval(() => {
  const r = store.getRun(run.runId)!;
  const line = r.steps.map((s) => `${s.key}:${s.status}`).join(" ");
  if (line !== lastLine) console.log(line);
  lastLine = line;
}, 2000);
await app.drain();
clearInterval(t);
const r = store.getRun(run.runId)!;
for (const s of r.steps) console.log(`${s.status.padEnd(8)} ${s.key.padEnd(12)} ${s.detail ?? ""} ${s.link ?? ""}`);
console.log(JSON.stringify({ status: r.status, result: r.result, error: r.error }, null, 2));
process.exit(r.status === "done" ? 0 : 1);
