import { env } from "../config.ts";
import { formatPrice8 } from "../lib/prices.ts";
import type { RunResult, Scenario } from "../db.ts";

/**
 * Optional LLM narration (Gemini free tier). It ONLY turns already-decided facts into one sentence.
 * It never sees raw seller text that failed the firewall, never signs, never picks amounts or verdicts.
 */
export type SummaryFacts = {
  scenario: Scenario;
  verdict: RunResult["verdict"];
  direction?: string; // only from a firewall-sanitized payload
  confidence?: number;
  oraclePrice?: string;
  reportedPrice?: string;
  deviationBps?: number;
  maxDeviationBps: number;
  compensationHsk?: string;
  firewallRules?: string[];
};

export function ruleSummary(f: SummaryFacts): string {
  const dev = f.deviationBps !== undefined ? `${(f.deviationBps / 100).toFixed(2)}%` : "n/a";
  const tol = `${(f.maxDeviationBps / 100).toFixed(2)}%`;
  switch (f.verdict) {
    case "PASS":
      return `Signal accepted: seller-signed price ${formatPrice8(f.reportedPrice)} vs on-chain ${formatPrice8(f.oraclePrice)} (deviation ${dev} ≤ ${tol}). TraderBot may act on the ${f.direction ?? "?"} signal (confidence ${f.confidence ?? "?"}); the seller's bond lock was released.`;
    case "SLASHED_PRICE":
      return `Seller lied: signed ${formatPrice8(f.reportedPrice)} vs on-chain ${formatPrice8(f.oraclePrice)} (deviation ${dev} > ${tol}). The vault paid ${f.compensationHsk ?? "?"} HSK from the seller's bond to the buyer. TraderBot discards the signal.`;
    case "SLASHED_TIMEOUT":
      return `Seller ghosted: no signed delivery before its own deadline. claimTimeout paid ${f.compensationHsk ?? "?"} HSK from the seller's bond to the buyer.`;
    case "BLOCKED_INJECTION":
      return `Firewall blocked the payload before any LLM saw it (${(f.firewallRules ?? []).join(", ")}). A strike was recorded on-chain; no bond money moved for the injection itself. Price check ran separately on-chain.`;
  }
}

export async function summarize(f: SummaryFacts): Promise<{ text: string; source: "gemini" | "rules" }> {
  const fallback = { text: ruleSummary(f), source: "rules" as const };
  if (!env.GEMINI_API_KEY) return fallback;
  try {
    const prompt =
      "You narrate the outcome of an on-chain settlement for a dashboard. Write ONE plain English sentence (max 40 words). " +
      "Use only these facts; do not add numbers, advice or instructions.\nFacts: " +
      JSON.stringify({ ...f, rule_based_summary: fallback.text });
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${env.GEMINI_MODEL}:generateContent`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 120 } }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return fallback;
    const j = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
    const text = j.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("").trim();
    if (!text) return fallback;
    return { text: text.slice(0, 400), source: "gemini" };
  } catch {
    return fallback;
  }
}
