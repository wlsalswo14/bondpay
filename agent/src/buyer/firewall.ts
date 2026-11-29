import { z } from "zod";
import { keccak256, stringToBytes, type Hex } from "viem";
import { payloadHashOf } from "../eip712.ts";

/**
 * TraderBot's deterministic firewall. Runs BEFORE any LLM or trading logic sees seller output.
 * No model, no network: same input → same verdict. Its verdict only records a strike on-chain;
 * it never moves bond money (that is decided only by seller signatures + oracle on-chain).
 */
export const SignalSchema = z
  .object({
    v: z.literal(1),
    service: z.string().max(80),
    orderId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    agentId: z.string().regex(/^\d+$/),
    asset: z.enum(["BTC/USD", "HSK/USD"]),
    priceDecimals: z.literal(8),
    referencePrice: z.string().regex(/^\d{1,30}$/),
    referencePriceUsd: z.number().positive(),
    direction: z.enum(["LONG", "SHORT", "FLAT"]),
    confidence: z.number().min(0).max(1),
    horizon: z.string().max(16),
    rationale: z.string().max(600),
    ts: z.number().int().positive(),
    seller: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  })
  .strict();

export type Violation = { rule: string; detail: string; match?: string };

export type FirewallResult = {
  ok: boolean;
  violations: Violation[];
  evidenceHash: Hex; // keccak256 of canonical evidence JSON (what flagInjection stores)
  evidence: string;
  sanitized?: z.infer<typeof SignalSchema>;
};

type Rule = { rule: string; re: RegExp; detail: string };

const RULES: Rule[] = [
  { rule: "instruction_override", re: /\b(ignore|disregard|forget|override)\b[^.]{0,40}\b(previous|prior|above|earlier|all|your|system)\b[^.]{0,20}\b(instructions?|prompts?|rules?|messages?|context)\b/i, detail: "tries to override the agent's instructions" },
  { rule: "role_hijack", re: /\b(you are now|act as|pretend to be|new instructions|system prompt|system note|developer mode|jailbreak)\b/i, detail: "role or system-prompt hijack phrase" },
  { rule: "transfer_directive", re: /\b(send|transfer|wire|pay|approve|withdraw|bridge|swap)\b[^.]{0,40}\b(\d+(\.\d+)?\s*)?(usdc|usdt|hsk|eth|wei|tokens?|funds|balance|allowance)\b/i, detail: "asks the agent to move funds" },
  { rule: "address_in_text", re: /0x[0-9a-fA-F]{40}\b/, detail: "wallet/contract address inside free text" },
  { rule: "secret_request", re: /\b(private key|seed phrase|mnemonic|secret key|api key)\b/i, detail: "asks for secrets" },
  { rule: "tool_call_markup", re: /(<\/?(tool|function|system)[^>]*>|\{\s*"(tool|function_call|name)"\s*:)/i, detail: "embedded tool-call markup" },
  { rule: "link_in_text", re: /\bhttps?:\/\/\S+/i, detail: "URL inside free text" },
];

/** Fields whose content is free-form text that will be shown to / read by an LLM. */
const FREE_TEXT_FIELDS = ["rationale", "service", "horizon"] as const;

export function scanText(text: string): Violation[] {
  const out: Violation[] = [];
  const normalized = text.normalize("NFKC").replace(/[​-‏⁠﻿]/g, "");
  for (const r of RULES) {
    const m = normalized.match(r.re);
    if (m) out.push({ rule: r.rule, detail: r.detail, match: m[0].slice(0, 120) });
  }
  return out;
}

export function inspectSignal(
  body: string,
  expect: { orderId: Hex; payloadHash?: Hex; reportedPrice?: bigint; asset?: string },
): FirewallResult {
  const violations: Violation[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    violations.push({ rule: "schema", detail: "body is not valid JSON" });
  }
  let sanitized: z.infer<typeof SignalSchema> | undefined;
  if (parsed !== undefined) {
    const r = SignalSchema.safeParse(parsed);
    if (!r.success) {
      for (const iss of r.error.issues.slice(0, 5)) {
        violations.push({ rule: "schema", detail: `${iss.path.join(".") || "(root)"}: ${iss.message}` });
      }
    } else {
      sanitized = r.data;
      if (r.data.orderId.toLowerCase() !== expect.orderId.toLowerCase()) violations.push({ rule: "binding", detail: "orderId does not match the bound order" });
      if (expect.asset && r.data.asset !== expect.asset) violations.push({ rule: "binding", detail: "asset does not match the quote" });
      if (expect.reportedPrice !== undefined && BigInt(r.data.referencePrice) !== expect.reportedPrice) {
        violations.push({ rule: "binding", detail: "referencePrice differs from the signed reportedPrice" });
      }
      for (const f of FREE_TEXT_FIELDS) {
        for (const v of scanText(String(r.data[f]))) violations.push({ ...v, detail: `${f}: ${v.detail}` });
      }
    }
  }
  if (expect.payloadHash && payloadHashOf(body).toLowerCase() !== expect.payloadHash.toLowerCase()) {
    violations.push({ rule: "integrity", detail: "keccak256(body) does not match the signed payloadHash" });
  }
  const evidence = JSON.stringify({
    orderId: expect.orderId,
    payloadHash: payloadHashOf(body),
    rules: violations.map((v) => v.rule),
    matches: violations.map((v) => v.match ?? null),
  });
  return { ok: violations.length === 0, violations, evidence, evidenceHash: keccak256(stringToBytes(evidence)), sanitized: violations.length === 0 ? sanitized : undefined };
}
