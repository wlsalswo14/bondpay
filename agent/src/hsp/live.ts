import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createPublicClient, http, type LocalAccount } from "viem";
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { erc20Abi } from "../abi.ts";
import { AGENT_ROOT, env, MERCHANT_NAME } from "../config.ts";
import type { ChainOption, HspOrder, HspPayer, HspSigned, HspStatus, HspSubmitted, PayRequest } from "./types.ts";

/**
 * Live HSP Agentic Payment client (Streamable HTTP MCP, https://mcp-qa.hashkeymerchant.com/).
 * Flow (official guide rev. 2026-10-30):
 *   get_chain_config → create_order(merchant_name, pay_to, cart_mandate[x402 v2])
 *   → prepare_payment(flow_id, payer, protocol) → EIP-712 sign (buyer key, viem)
 *   → finalize_payment(signature, payment_payload, payment_mandate_contents, cart_hash)
 *   → submit_payment(payment_mandate_json) → query_payment every 15 s.
 * Argument names are resolved against the live tool input schemas (listTools) because the guide
 * says to use the server's schema as the authority.
 */

export const REQUIRED_TOOLS = [
  "get_chain_config",
  "create_order",
  "get_order",
  "prepare_payment",
  "finalize_payment",
  "estimate_fee",
  "submit_payment",
  "query_payment",
] as const;

type JsonSchema = {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  $ref?: string;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  $defs?: Record<string, JsonSchema>;
  definitions?: Record<string, JsonSchema>;
  description?: string;
};

export class HspToolError extends Error {
  constructor(
    readonly tool: string,
    message: string,
    readonly code?: string | number,
    readonly payload?: unknown,
  ) {
    super(`${tool}: ${message}`);
  }
  get isQuoteExpired(): boolean {
    const s = `${this.code ?? ""} ${this.message}`;
    return /30043/.test(s) || /quote[^a-z]*(has\s+)?expired|expired[^a-z]*quote/i.test(s);
  }
}

export class HspMcpSession {
  private client?: Client;
  schemas = new Map<string, JsonSchema>();
  descriptions = new Map<string, string>();

  constructor(readonly url: string = env.HSP_MCP_URL) {}

  async connect(): Promise<void> {
    const client = new Client({ name: "bondpay-traderbot", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(this.url));
    await client.connect(transport);
    const { tools } = await client.listTools();
    for (const t of tools) {
      this.schemas.set(t.name, t.inputSchema as JsonSchema);
      if (t.description) this.descriptions.set(t.name, t.description);
    }
    this.client = client;
    try {
      const dir = resolve(AGENT_ROOT, "hsp");
      mkdirSync(dir, { recursive: true });
      writeFileSync(resolve(dir, "tools.schema.json"), JSON.stringify(tools, null, 2));
    } catch {
      /* non-fatal */
    }
  }

  missingTools(): string[] {
    return REQUIRED_TOOLS.filter((t) => !this.schemas.has(t));
  }

  async close(): Promise<void> {
    await this.client?.close().catch(() => {});
    this.client = undefined;
  }

  // -------- schema helpers

  private resolveRef(root: JsonSchema, s: JsonSchema | undefined): JsonSchema | undefined {
    let cur = s;
    for (let i = 0; cur?.$ref && i < 8; i++) {
      const m = cur.$ref.match(/^#\/(\$defs|definitions)\/(.+)$/);
      if (!m) break;
      cur = (m[1] === "$defs" ? root.$defs : root.definitions)?.[m[2]!];
    }
    if (cur && !cur.properties && (cur.allOf || cur.anyOf || cur.oneOf)) {
      const parts = (cur.allOf ?? cur.anyOf ?? cur.oneOf)!.map((p) => this.resolveRef(root, p)).filter(Boolean) as JsonSchema[];
      const withProps = parts.find((p) => p.properties);
      if (withProps) return withProps;
    }
    return cur;
  }

  props(tool: string): Record<string, JsonSchema> {
    return this.schemas.get(tool)?.properties ?? {};
  }

  /** First candidate present in the tool's schema, else the first candidate. */
  argName(tool: string, candidates: string[]): string {
    const p = this.props(tool);
    return candidates.find((c) => c in p) ?? candidates[0]!;
  }

  /** Coerce object↔string to match the declared schema type (guide: "use the types required by the live schema"). */
  coerce(tool: string, name: string, value: unknown): unknown {
    const root = this.schemas.get(tool) ?? {};
    const s = this.resolveRef(root, this.props(tool)[name]);
    const t = Array.isArray(s?.type) ? s?.type : s?.type ? [s.type] : [];
    if (t.includes("string") && !t.includes("object") && value !== null && typeof value === "object") return JSON.stringify(value);
    if ((t.includes("object") || t.includes("array")) && !t.includes("string") && typeof value === "string") {
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }
    if (t.includes("integer") || t.includes("number")) {
      if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
    }
    return value;
  }

  /** Drops keys not allowed by a schema with additionalProperties:false (recursively). */
  prune(tool: string, name: string, value: unknown): unknown {
    const root = this.schemas.get(tool) ?? {};
    const walk = (v: unknown, s: JsonSchema | undefined): unknown => {
      s = this.resolveRef(root, s);
      if (!s || v === null || typeof v !== "object") return v;
      if (Array.isArray(v)) return v.map((x) => walk(x, s!.items));
      if (!s.properties) return v;
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (k in s.properties) out[k] = walk(x, s.properties[k]);
        else if (s.additionalProperties !== false) out[k] = x;
      }
      return out;
    };
    return walk(value, this.props(tool)[name]);
  }

  // -------- calling

  async call(tool: string, args: Record<string, unknown>): Promise<any> {
    if (!this.client) throw new Error("HSP MCP not connected");
    const res = (await this.client.callTool({ name: tool, arguments: args }, undefined, { timeout: 90_000 })) as {
      isError?: boolean;
      content?: Array<{ type: string; text?: string }>;
      structuredContent?: unknown;
    };
    const text = (res.content ?? [])
      .filter((c) => c.type === "text")
      .map((c) => c.text ?? "")
      .join("");
    let data: any = res.structuredContent;
    if (data === undefined) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (res.isError) {
      const code = typeof data === "object" && data ? (data.code ?? data.error_code ?? data.error?.code) : undefined;
      throw new HspToolError(tool, typeof data === "string" ? data : JSON.stringify(data).slice(0, 600), code, data);
    }
    // Unwrap {code, msg, data} envelopes.
    if (data && typeof data === "object" && "code" in data && ("data" in data || "msg" in data)) {
      if (data.code !== 0 && data.code !== "0" && data.code !== 200) {
        throw new HspToolError(tool, String(data.msg ?? data.message ?? "error"), data.code, data);
      }
      if ("data" in data) data = data.data;
    }
    return data;
  }
}

// ---------------------------------------------------------------- parsing helpers

function pick(obj: any, ...keys: string[]): any {
  if (!obj || typeof obj !== "object") return undefined;
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return obj[k];
  return undefined;
}

/** Find a value by key anywhere in a nested object (breadth-first). */
export function deepFind(obj: any, keys: string[]): any {
  const q: any[] = [obj];
  const seen = new Set<any>();
  while (q.length) {
    const cur = q.shift();
    if (!cur || typeof cur !== "object" || seen.has(cur)) continue;
    seen.add(cur);
    for (const k of keys) if (cur[k] !== undefined && cur[k] !== null && cur[k] !== "") return cur[k];
    for (const v of Object.values(cur)) if (v && typeof v === "object") q.push(v);
  }
  return undefined;
}

/** Extracts every (network, token) option from a get_chain_config response, whatever its nesting. */
export function extractChainOptions(cfg: unknown): ChainOption[] {
  const out: ChainOption[] = [];
  const visit = (node: any, ctx: { network?: string; chainId?: number }) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach((n) => visit(n, ctx));
      return;
    }
    const network = pick(node, "network", "network_name", "name") ?? ctx.network;
    const chainIdRaw = pick(node, "chain_id", "chainId");
    const chainId = chainIdRaw !== undefined ? Number(chainIdRaw) : ctx.chainId;
    const address = pick(node, "address", "contract_address", "token_address");
    const protocol = pick(node, "payment_protocol", "protocol");
    if (typeof address === "string" && /^0x[0-9a-fA-F]{40}$/.test(address) && (protocol || node.decimals !== undefined)) {
      out.push({
        network: String(ctx.network ?? network ?? ""),
        chainId: Number(chainId ?? 0),
        coin: String(pick(node, "coin", "symbol", "token", "name") ?? ""),
        address: address as `0x${string}`,
        decimals: Number(pick(node, "decimals") ?? 6),
        protocol: String(protocol ?? "eip3009"),
      });
      return;
    }
    const nextCtx = {
      network: typeof pick(node, "network") === "string" ? pick(node, "network") : ctx.network,
      chainId: chainId,
    };
    for (const v of Object.values(node)) if (v && typeof v === "object") visit(v, nextCtx);
  };
  visit(cfg, {});
  return out;
}

export function chooseOption(opts: ChainOption[], prefer: { network?: string; coin?: string } = {}): ChainOption | undefined {
  let c = opts;
  if (prefer.network) {
    const f = c.filter((o) => o.network.toLowerCase() === prefer.network!.toLowerCase() || String(o.chainId) === prefer.network);
    if (f.length) c = f;
  }
  if (prefer.coin) {
    const f = c.filter((o) => o.coin.toUpperCase() === prefer.coin!.toUpperCase());
    if (f.length) c = f;
  }
  return c.find((o) => o.protocol === "eip3009") ?? c[0];
}

export function usdValue(cents: number): string {
  return (cents / 100).toFixed(2);
}

function rfc3339(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Converts numeric strings in EIP-712 messages to bigint according to the declared field types. */
export function normalizeTypedMessage(types: Record<string, Array<{ name: string; type: string }>>, primaryType: string, message: any): any {
  const conv = (typeName: string, value: any): any => {
    const arr = typeName.match(/^(.*)\[(\d*)\]$/);
    if (arr) return Array.isArray(value) ? value.map((v) => conv(arr[1]!, v)) : value;
    if (/^u?int\d*$/.test(typeName)) return typeof value === "bigint" ? value : BigInt(value);
    const fields = types[typeName];
    if (fields && value && typeof value === "object") {
      const o: any = {};
      for (const f of fields) o[f.name] = conv(f.type, value[f.name]);
      return o;
    }
    return value;
  };
  return conv(primaryType, message);
}

export function buildCartMandate(req: PayRequest, opt: ChainOption, payTo: string) {
  const short = req.orderId.slice(2, 14);
  const stamp = Date.now().toString(36);
  const value = usdValue(req.amountUsdCents);
  return {
    contents: {
      id: `bondpay-${short}-${stamp}`,
      user_cart_confirmation_required: false,
      merchant_name: MERCHANT_NAME,
      cart_expiry: rfc3339(new Date(Date.now() + 2 * 3600_000)),
      payment_request: {
        method_data: [
          {
            supported_methods: "https://www.x402.org/",
            data: {
              x402Version: 2,
              network: opt.network,
              chain_id: opt.chainId,
              contract_address: opt.address,
              pay_to: payTo,
              coin: opt.coin,
            },
          },
        ],
        details: {
          id: `bondpay-pr-${short}-${stamp}`,
          display_items: [{ label: req.label, amount: { currency: "USD", value } }],
          total: { label: "Total", amount: { currency: "USD", value } },
        },
      },
    },
  };
}

// ---------------------------------------------------------------- payer

export class LiveHspPayer implements HspPayer {
  readonly mode = "live" as const;
  private chainOptions?: ChainOption[];

  constructor(
    private readonly session: HspMcpSession,
    private readonly payer: LocalAccount,
    private readonly log: (m: string) => void = () => {},
    private readonly balanceOf?: (opt: ChainOption, payer: `0x${string}`) => Promise<bigint | undefined>,
  ) {}

  async chainConfig(): Promise<ChainOption> {
    if (!this.chainOptions) {
      const cfg = await this.session.call("get_chain_config", {});
      this.chainOptions = extractChainOptions(cfg);
      this.log(`get_chain_config → ${this.chainOptions.length} option(s)`);
    }
    const opt = chooseOption(this.chainOptions, { network: env.HSP_NETWORK, coin: env.HSP_COIN });
    if (!opt) throw new Error("get_chain_config returned no usable network/token option");
    return opt;
  }

  async createOrder(req: PayRequest): Promise<HspOrder> {
    const opt = await this.chainConfig();
    const s = this.session;
    const cart = buildCartMandate(req, opt, req.payTo);
    const args: Record<string, unknown> = {
      [s.argName("create_order", ["merchant_name"])]: MERCHANT_NAME,
      [s.argName("create_order", ["pay_to", "payTo", "recipient"])]: req.payTo,
    };
    const cartName = s.argName("create_order", ["cart_mandate", "cartMandate", "cart"]);
    args[cartName] = s.coerce("create_order", cartName, s.prune("create_order", cartName, cart));
    const r = await s.call("create_order", args);
    const flowId = deepFind(r, ["flow_id", "flowId"]);
    const paymentRequestId = deepFind(r, ["payment_request_id", "paymentRequestId"]) ?? cart.contents.payment_request.details.id;
    if (!flowId) throw new Error(`create_order returned no flow_id: ${JSON.stringify(r).slice(0, 300)}`);
    return {
      mode: "live",
      flowId: String(flowId),
      paymentRequestId: String(paymentRequestId),
      paymentUrl: deepFind(r, ["payment_url", "paymentUrl"]),
      option: opt,
      cartId: cart.contents.id,
      raw: r,
    };
  }

  private async tokenBalance(opt: ChainOption): Promise<bigint | undefined> {
    if (this.balanceOf) return this.balanceOf(opt, this.payer.address);
    const rpc = opt.chainId === env.CHAIN_ID ? env.RPC_URL : env.HSP_PAY_RPC_URL;
    try {
      const pc = createPublicClient({ transport: http(rpc, { timeout: 15_000 }) });
      return await pc.readContract({ address: opt.address, abi: erc20Abi, functionName: "balanceOf", args: [this.payer.address] });
    } catch (e) {
      this.log(`balance check failed: ${(e as Error).message}`);
      return undefined;
    }
  }

  async sign(order: HspOrder, resigns = 0): Promise<HspSigned> {
    const s = this.session;
    const opt = order.option ?? (await this.chainConfig());
    const args: Record<string, unknown> = {
      [s.argName("prepare_payment", ["flow_id", "flowId"])]: order.flowId,
      [s.argName("prepare_payment", ["payer", "payer_address", "from", "from_address", "wallet_address"])]: this.payer.address,
      [s.argName("prepare_payment", ["protocol", "payment_protocol"])]: opt.protocol,
    };
    if ("payment_request_id" in s.props("prepare_payment")) args.payment_request_id = order.paymentRequestId;
    const prepared = await s.call("prepare_payment", args);

    const eip712 = typeof prepared.eip712 === "string" ? JSON.parse(prepared.eip712) : prepared.eip712;
    if (!eip712?.types || !eip712?.message) throw new Error("prepare_payment returned no eip712 data");
    const tokenTotalRaw = prepared.token_total_raw !== undefined ? String(prepared.token_total_raw) : undefined;

    // Guide: check the balance before signing; never sign if below token_total_raw.
    if (tokenTotalRaw) {
      const bal = await this.tokenBalance(opt);
      if (bal !== undefined && bal < BigInt(tokenTotalRaw)) {
        throw new Error(`payer ${this.payer.address} holds ${bal} raw ${opt.coin} < token_total_raw ${tokenTotalRaw}; fund it manually (not signing)`);
      }
    }

    const { EIP712Domain: _drop, ...types } = eip712.types as Record<string, Array<{ name: string; type: string }>>;
    const domain = { ...eip712.domain };
    if (domain.chainId !== undefined) domain.chainId = Number(domain.chainId);
    const message = normalizeTypedMessage(types, eip712.primaryType, eip712.message);
    const signature = await this.payer.signTypedData({ domain, types, primaryType: eip712.primaryType, message } as never);

    const fin: Record<string, unknown> = {};
    const put = (cands: string[], v: unknown) => {
      const n = s.argName("finalize_payment", cands);
      fin[n] = s.coerce("finalize_payment", n, v);
    };
    put(["signature", "wallet_signature"], signature);
    put(["payment_payload"], prepared.payment_payload);
    put(["payment_mandate_contents"], prepared.payment_mandate_contents);
    put(["cart_hash"], prepared.cart_hash);
    if ("flow_id" in s.props("finalize_payment")) fin.flow_id = order.flowId;
    const finalized = await s.call("finalize_payment", fin);
    const mandate = finalized?.payment_mandate_json ?? deepFind(finalized, ["payment_mandate_json"]) ?? finalized;

    return {
      tokenTotalRaw,
      quoteExpiresAt: prepared.quote_expires_at,
      payer: prepared.payer ?? this.payer.address,
      prepared,
      signature,
      mandate,
      resigns,
    };
  }

  async submit(order: HspOrder, signed: HspSigned): Promise<HspSubmitted> {
    const s = this.session;
    let cur = signed;
    for (let attempt = 0; attempt < 3; attempt++) {
      // Re-sign proactively if the 5-minute quote is about to expire.
      if (cur.quoteExpiresAt && Date.parse(cur.quoteExpiresAt) - Date.now() < 20_000) {
        this.log("quote about to expire → prepare_payment again and re-sign");
        cur = await this.sign(order, cur.resigns + 1);
      }
      const n = s.argName("submit_payment", ["payment_mandate_json", "payment_mandate"]);
      try {
        const r = await s.call("submit_payment", { [n]: s.coerce("submit_payment", n, cur.mandate) });
        const status = String(deepFind(r, ["status"]) ?? "payment-submitted");
        return { status, raw: r, resigns: cur.resigns };
      } catch (e) {
        if (e instanceof HspToolError && e.isQuoteExpired) {
          this.log(`submit_payment: quote expired (${e.code ?? "30043"}) → re-sign`);
          cur = await this.sign(order, cur.resigns + 1);
          continue;
        }
        // Uncertain outcome: guide says query before acting; never blindly resubmit.
        try {
          const st = await this.query(order);
          if (st.status && st.status !== "payment-required") return { status: st.status, raw: st.raw, resigns: cur.resigns };
        } catch {
          /* ignore */
        }
        throw e;
      }
    }
    throw new Error("submit_payment: quote kept expiring after 3 attempts");
  }

  async query(order: HspOrder): Promise<HspStatus> {
    const s = this.session;
    const p = s.props("query_payment");
    const args: Record<string, unknown> = {};
    if ("flow_id" in p || !("payment_request_id" in p)) args[s.argName("query_payment", ["flow_id", "flowId"])] = order.flowId;
    if ("payment_request_id" in p) args.payment_request_id = order.paymentRequestId;
    args[s.argName("query_payment", ["expected_merchant_name", "merchant_name"])] = MERCHANT_NAME;
    const r = await s.call("query_payment", args);
    const payment = r?.payment ?? deepFind(r, ["payment"]) ?? r;
    const status = String(pick(payment, "status") ?? deepFind(r, ["status"]) ?? "unknown");
    const av = deepFind(r, ["attribution_verified", "attributionVerified"]);
    const chainIdRaw = deepFind(r, ["chain_id", "chainId"]);
    return {
      status,
      txHash: pick(payment, "tx_signature", "tx_hash") || undefined,
      attributionVerified: av === undefined ? undefined : av === true || av === "true",
      network: pick(payment, "network") ?? order.option?.network,
      chainId: chainIdRaw !== undefined ? Number(chainIdRaw) : order.option?.chainId,
      statusReason: pick(payment, "status_reason"),
      raw: r,
    };
  }
}
