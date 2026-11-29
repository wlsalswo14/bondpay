/**
 * Exercises the LIVE HSP client against a local fake MCP server (Streamable HTTP) that mimics the
 * official flow: 8 tools, x402 v2 cart, eip3009 TransferWithAuthorization, 30043 on first submit,
 * query_payment status progression and attribution_verified. Nothing here touches the real HSP.
 */
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server as HttpServer } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { verifyTypedData, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { HspMcpSession, LiveHspPayer, extractChainOptions, normalizeTypedMessage } from "../src/hsp/live.ts";
import { MERCHANT_NAME } from "../src/config.ts";
import { FakeVault } from "./fakeChain.ts";
import { Store } from "../src/db.ts";
import { SignalDesk } from "../src/seller/signalDesk.ts";
import { newRun, TraderBot } from "../src/buyer/traderBot.ts";

const payer = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const seller = privateKeyToAccount("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6");
const USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";

type Flow = { flowId: string; prId: string; merchant: string; payTo: string; submits: number; queries: number; signed?: boolean };
const flows = new Map<string, Flow>();
const calls: string[] = [];

const obj = (props: Record<string, unknown>, required: string[]) => ({ type: "object", properties: props, required });
const TOOLS = [
  { name: "get_chain_config", inputSchema: obj({}, []) },
  {
    name: "create_order",
    inputSchema: obj({ merchant_name: { type: "string" }, pay_to: { type: "string" }, cart_mandate: { type: "object" } }, ["merchant_name", "pay_to", "cart_mandate"]),
  },
  { name: "get_order", inputSchema: obj({ flow_id: { type: "string" } }, ["flow_id"]) },
  { name: "prepare_payment", inputSchema: obj({ flow_id: { type: "string" }, payer_address: { type: "string" }, protocol: { type: "string" } }, ["flow_id", "payer_address", "protocol"]) },
  {
    name: "finalize_payment",
    inputSchema: obj(
      { signature: { type: "string" }, payment_payload: { type: "object" }, payment_mandate_contents: { type: "object" }, cart_hash: { type: "string" } },
      ["signature", "payment_payload", "payment_mandate_contents", "cart_hash"],
    ),
  },
  { name: "estimate_fee", inputSchema: obj({ flow_id: { type: "string" } }, []) },
  { name: "submit_payment", inputSchema: obj({ payment_mandate_json: { type: "string" } }, ["payment_mandate_json"]) },
  { name: "query_payment", inputSchema: obj({ flow_id: { type: "string" }, payment_request_id: { type: "string" }, expected_merchant_name: { type: "string" } }, ["expected_merchant_name"]) },
];

const domain = { name: "USDC", version: "2", chainId: 11155111, verifyingContract: USDC } as const;
const types = {
  EIP712Domain: [
    { name: "name", type: "string" },
    { name: "version", type: "string" },
    { name: "chainId", type: "uint256" },
    { name: "verifyingContract", type: "address" },
  ],
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
};

function text(o: unknown, isError = false) {
  return { content: [{ type: "text", text: JSON.stringify(o) }], ...(isError ? { isError: true } : {}) };
}

function handle(name: string, a: any) {
  calls.push(name);
  switch (name) {
    case "get_chain_config":
      return text({ code: 0, msg: "success", data: { networks: [{ network: "sepolia", chain_id: 11155111, tokens: [{ symbol: "USDC", address: USDC, decimals: 6, payment_protocol: "eip3009" }] }] } });
    case "create_order": {
      const c = a.cart_mandate.contents;
      assert.equal(a.merchant_name, MERCHANT_NAME);
      assert.equal(c.payment_request.method_data[0].supported_methods, "https://www.x402.org/");
      assert.equal(c.payment_request.method_data[0].data.x402Version, 2);
      assert.equal(c.payment_request.details.total.amount.currency, "USD");
      assert.match(c.cart_expiry, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
      const f: Flow = { flowId: `flow-${flows.size + 1}`, prId: c.payment_request.details.id, merchant: a.merchant_name, payTo: a.pay_to, submits: 0, queries: 0 };
      flows.set(f.flowId, f);
      return text({ flow_id: f.flowId, payment_request_id: f.prId, payment_url: `https://pay.example/${f.flowId}` });
    }
    case "prepare_payment": {
      const f = flows.get(a.flow_id)!;
      assert.equal(a.protocol, "eip3009");
      const message = { from: a.payer_address, to: f.payTo, value: "50000", validAfter: "0", validBefore: String(Math.floor(Date.now() / 1000) + 300), nonce: `0x${"42".repeat(32)}` };
      return text({
        eip712: { domain, types, primaryType: "TransferWithAuthorization", message },
        cart_hash: "ab".repeat(32),
        token_total_raw: "50000",
        quote_expires_at: new Date(Date.now() + 300_000).toISOString(),
        pay_to: f.payTo,
        payer: a.payer_address,
        payment_request_id: f.prId,
        payment_payload: { payload: { signature: "" }, flow_id: f.flowId, message },
        payment_mandate_contents: { flow_id: f.flowId },
      });
    }
    case "finalize_payment":
      return (async () => {
        const msg = a.payment_payload.message;
        const ok = await verifyTypedData({
          address: payer.address,
          domain,
          types: { TransferWithAuthorization: types.TransferWithAuthorization },
          primaryType: "TransferWithAuthorization",
          message: normalizeTypedMessage({ TransferWithAuthorization: types.TransferWithAuthorization }, "TransferWithAuthorization", msg),
          signature: a.signature as Hex,
        });
        if (!ok) return text({ code: 10001, msg: "bad signature" }, true);
        const f = flows.get(a.payment_mandate_contents.flow_id)!;
        f.signed = true;
        return text({ payment_mandate_json: JSON.stringify({ flow_id: f.flowId, jwt: "eyJ.fake.jwt" }) });
      })();
    case "submit_payment": {
      assert.equal(typeof a.payment_mandate_json, "string");
      const f = flows.get(JSON.parse(a.payment_mandate_json).flow_id)!;
      f.submits++;
      if (f.submits === 1) return text({ code: 30043, msg: "quote expired, please re-sign" }, true);
      return text({ status: "payment-submitted" });
    }
    case "query_payment": {
      const f = [...flows.values()].find((x) => x.flowId === a.flow_id || x.prId === a.payment_request_id)!;
      f.queries++;
      const status = f.queries === 1 ? "payment-processing" : f.queries === 2 ? "payment-included" : "payment-finalized";
      return text({
        attribution_verified: a.expected_merchant_name === f.merchant,
        payment: { status, network: "sepolia", tx_signature: f.queries >= 2 ? `0x${"cd".repeat(32)}` : "", payer_address: payer.address, to_pay_address: f.payTo },
      });
    }
    default:
      return text({});
  }
}

let http: HttpServer;
let url = "";

before(async () => {
  http = createServer(async (req, res) => {
    const server = new Server({ name: "fake-hsp", version: "0.0.1" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS.map((t) => ({ ...t, description: t.name })) }) as never);
    server.setRequestHandler(CallToolRequestSchema, async (r) => (await handle(r.params.name, r.params.arguments ?? {})) as never);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    let body = "";
    for await (const chunk of req) body += chunk;
    await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined);
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", () => r()));
  const addr = http.address() as { port: number };
  url = `http://127.0.0.1:${addr.port}/`;
});

after(() => http.close());

test("extractChainOptions handles nested configs", () => {
  const o = extractChainOptions({ networks: [{ network: "sepolia", chain_id: 11155111, tokens: [{ symbol: "USDC", address: USDC, decimals: 6, payment_protocol: "eip3009" }] }] });
  assert.deepEqual(o, [{ network: "sepolia", chainId: 11155111, coin: "USDC", address: USDC, decimals: 6, protocol: "eip3009" }]);
});

test("live HSP flow: create → prepare → sign → finalize → submit (30043 → re-sign) → query", async () => {
  const s = new HspMcpSession(url);
  await s.connect();
  assert.deepEqual(s.missingTools(), []);
  const p = new LiveHspPayer(s, payer, () => {}, async () => 10_000_000n);
  const order = await p.createOrder({ amountUsdCents: 5, payTo: seller.address, orderId: `0x${"11".repeat(32)}`, label: "test" });
  assert.equal(order.option?.chainId, 11155111);
  const signed = await p.sign(order);
  assert.equal(signed.tokenTotalRaw, "50000");
  const sub = await p.submit(order, signed);
  assert.equal(sub.status, "payment-submitted");
  assert.equal(sub.resigns, 1, "should re-sign once after 30043");
  const q1 = await p.query(order);
  assert.equal(q1.status, "payment-processing");
  assert.equal(q1.attributionVerified, true);
  await s.close();
});

test("live HSP: refuses to sign when balance < token_total_raw", async () => {
  const s = new HspMcpSession(url);
  await s.connect();
  const p = new LiveHspPayer(s, payer, () => {}, async () => 1n);
  const order = await p.createOrder({ amountUsdCents: 5, payTo: seller.address, orderId: `0x${"22".repeat(32)}`, label: "test" });
  await assert.rejects(p.sign(order), /not signing/);
  await s.close();
});

test("TraderBot in live mode: attachPayment on-chain + polls until payment-included, ledger has HSP tx + attribution", async () => {
  const s = new HspMcpSession(url);
  await s.connect();
  const hsp = new LiveHspPayer(s, payer, () => {}, async () => 10_000_000n);
  const vault = new FakeVault(seller.address);
  const chain = vault.chain(payer.address, seller.address);
  const store = new Store(":memory:");
  const desk = new SignalDesk({ account: seller, reader: chain.reader, writer: chain.seller, agentId: 1n });
  const bot = new TraderBot({
    chain,
    seller: desk,
    hsp: () => hsp,
    store,
    agentId: 1n,
    amountUsdCents: 5,
    asset: "BTC/USD",
    confirmBudgetMs: 60_000,
    pollMs: 5,
    liveExtraDeadlineSec: 300,
    txLink: (h) => h,
    hspExplorer: () => "https://sepolia.etherscan.io",
    log: () => {},
  });
  const run = await bot.run(newRun("r1", "honest", "live"));
  assert.equal(run.status, "done", run.error);
  assert.equal(run.result?.verdict, "PASS");
  const confirm = run.steps.find((x) => x.key === "hsp_confirm")!;
  assert.match(confirm.detail ?? "", /payment-included/);
  assert.equal(confirm.link, `https://sepolia.etherscan.io/tx/0x${"cd".repeat(32)}`);
  const order = vault.orders.get(run.orderId as Hex)!;
  assert.notEqual(order.paymentRef, `0x${"0".repeat(64)}`, "attachPayment recorded");
  const row = store.ledger()[0]!;
  assert.equal(row.hspMode, "live");
  assert.equal(row.attributionVerified, true);
  assert.ok(row.attachTx);
  await new Promise((r) => setTimeout(r, 100)); // let the background follower reach payment-finalized
  assert.equal(store.ledger()[0]!.hspStatus, "payment-finalized");
  await s.close();
});
