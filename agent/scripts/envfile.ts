import { existsSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { resolve } from "node:path";
import { AGENT_ROOT } from "../src/config.ts";

export const ENV_PATH = resolve(AGENT_ROOT, ".env");

/** Sets KEY=value in agent/.env (gitignored), creating it from .env.example if needed. Never prints values. */
export function setEnvVar(key: string, value: string, overwrite = true): boolean {
  if (!existsSync(ENV_PATH)) copyFileSync(resolve(AGENT_ROOT, ".env.example"), ENV_PATH);
  const lines = readFileSync(ENV_PATH, "utf8").split(/\r?\n/);
  const i = lines.findIndex((l) => l.replace(/^\s*#\s*/, "").startsWith(`${key}=`));
  if (i >= 0) {
    const cur = lines[i]!;
    const isSet = !cur.trimStart().startsWith("#") && cur.slice(cur.indexOf("=") + 1).trim() !== "";
    if (isSet && !overwrite) return false;
    lines[i] = `${key}=${value}`;
  } else lines.push(`${key}=${value}`);
  writeFileSync(ENV_PATH, lines.join("\n"));
  process.env[key] = value;
  return true;
}
