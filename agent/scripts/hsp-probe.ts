/** One-shot HSP MCP probe: connect, list tools, print input schemas. Does not retry. */
import { env } from "../src/config.ts";
import { HspMcpSession } from "../src/hsp/live.ts";

const s = new HspMcpSession(env.HSP_MCP_URL);
try {
  await s.connect();
  console.log(`connected to ${env.HSP_MCP_URL}`);
  for (const [name, schema] of s.schemas) {
    console.log(`\n## ${name}\n${s.descriptions.get(name) ?? ""}\n${JSON.stringify(schema, null, 2)}`);
  }
  const missing = s.missingTools();
  console.log(missing.length ? `\nMISSING tools: ${missing.join(", ")}` : "\nall 8 tools present");
  if (process.argv.includes("--chain-config")) console.log(JSON.stringify(await s.call("get_chain_config", {}), null, 2));
  console.log("schemas saved to agent/hsp/tools.schema.json");
} catch (e) {
  const err = e as Error & { code?: number };
  console.error(`connect failed (code=${err.code ?? "?"}): ${err.message.slice(0, 300)}`);
  process.exitCode = 1;
} finally {
  await s.close();
}
