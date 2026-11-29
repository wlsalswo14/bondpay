# HSP Agentic Payment — guide notes (for the BondPay agent)

Source: DoraHacks "Agentic Payment Guide" tab of HSK Chain Horizon Hackathon · Seoul
(https://dorahacks.io/hackathon/hskchainseoul/agentic-payment-guide), documentation revision **2026-10-30**,
read 2026-11-28 in a browser (plain curl is blocked by AWS WAF). Cart-mandate field reference from
https://hashkey-merchant.github.io/en/#/cart-mandate (HashKey Merchant API docs, v2.3.0).

## Endpoint
- MCP config key `hsp-agentic-payment`, transport **Streamable HTTP**, URL `https://mcp-qa.hashkeymerchant.com/`.
- Health: `GET https://mcp-qa.hashkeymerchant.com/health` → `{"status":"ok"}` (process alive only).
- **IP allowlist required** (egress IP submitted to HSP Ops). Without it: Cloudflare **HTTP 403**.
  Guide: "If allowlisting has not been confirmed … pause connection attempts. Do not repeatedly retry a blocked endpoint."
  → our client probes once at start, then at most every `HSP_PROBE_INTERVAL_SEC` (600 s).
- App Key / Secret are managed server-side; participants configure nothing.

## Tools (all 8 must exist; do not proceed without `finalize_payment`)
`get_chain_config, create_order, get_order, prepare_payment, finalize_payment, estimate_fee, submit_payment, query_payment`

The guide does **not** publish input schemas: "Inspect the live input schemas … use the parameter types required by
those schemas. Do not invent arguments." → `HspMcpSession` reads `listTools` and resolves argument names/types from
the live schema (saved to `agent/hsp/tools.schema.json` on first successful connect; run `npm run hsp:probe`).

## Flow
1. `get_chain_config` → use its values for cart `network`, `chain_id`, `contract_address`, `coin`, and for
   `prepare_payment.protocol` (`tokens[].payment_protocol` = `eip3009` | `permit2`; `tokens[].address`, `tokens[].decimals`).
   Do not pick contract/network/protocol from memory.
2. `create_order(merchant_name, pay_to, cart_mandate)` — `amount.currency` must be `USD`; do **not** send
   `merchant_authorization`. Cart must include `contents.id`, `contents.cart_expiry` (RFC3339),
   `contents.payment_request.method_data[]` (`supported_methods: "https://www.x402.org/"`, `data.x402Version: 2`,
   network/token from step 1) and `contents.payment_request.details` (`id`, `total{label, amount{currency,value}}`,
   optional `display_items` whose sum must equal total). Server overrides each `data.pay_to` with `pay_to`.
   Returns `flow_id`, `payment_request_id`, `payment_url`. Keep both ids for recovery.
3. `prepare_payment(flow_id, payer, protocol)` (use schema's real param names) → returns
   `eip712{domain,types,primaryType,message}`, `cart_hash`, `token_total_raw`, `quote_expires_at`, `pay_to`, `payer`,
   `payment_request_id`, `payment_payload`, `payment_mandate_contents`.
   Check payer token balance ≥ `token_total_raw` before signing (exact token contract). Fee treatment from the order's
   `gas_fee_advanced`.
4. Sign **only** the returned `eip712` (primaryType `TransferWithAuthorization` for eip3009, `PermitTransferFrom` for permit2).
   65-byte 0x signature. Gateway broadcasts; payer never sends a tx.
5. `finalize_payment(signature, payment_payload, payment_mandate_contents, cart_hash)` — pass returned values unchanged
   (types per live schema). Server inserts signature, computes payment_hash, makes the JWT → `payment_mandate_json`.
6. `submit_payment(payment_mandate_json)` unchanged. Success = `payment-submitted` (not final).
   If uncertain: `query_payment` first; never duplicate the order or blindly resubmit.
7. Quote valid **5 minutes** (`quote_expires_at`). On expiry or Gateway error **30043**: `prepare_payment` again,
   sign the new `eip712` (new `token_total_raw`); never reuse the old signature.
8. `query_payment(flow_id or payment_request_id, expected_merchant_name)` every **15 s**.
   - keep polling: `payment-submitted`, `payment-verified`, `payment-processing`, `payment-included`, `payment-timeout`
   - stop: `payment-safe` ("on-chain, half of required confirmations, not yet finalized"),
     `payment-finalized` (irreversible), `payment-failed` (report `payment.status_reason`).
   - tx hash = `payment.tx_signature` (empty before broadcast).
   - after 10 min without safe/finalized/failed: report "Pending confirmation" with both ids and keep polling.
   - `attribution_verified` must be `true` before claiming the payment is attributed to the team.

## merchant_name
Team reporting name used for post-event aggregation; identical in `create_order` and `query_payment.expected_merchant_name`.
BondPay defines it once: `MERCHANT_NAME` in `agent/src/config.ts` (default `BondPay`).

## Result template (guide)
Payment status · Hackathon team (`merchant_name`) · Team attribution verified · Network · Raw authorization amount
(raw units) · Recipient · Payer · Transaction hash. Never fabricate a signature, tx hash, attribution or finality.

## Prerequisites the team does manually
- IP allowlisting; payer wallet funded with the exact test token (QA: Sepolia Circle USDC
  `0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238`); any Permit2 approval (not needed for eip3009/USDC).
- Guide example uses OKX Agentic Wallet; BondPay signs with the buyer's local viem key (same EIP-712 data).

## Error codes (Merchant API appendix)
10001 invalid params (400) · 10002 unauthorized · 10003 not found · 10004 conflict (duplicate payment_request_id) ·
10007 rate limited · 40001 mandate expired/consumed · 30043 quote expired → re-sign (Agentic guide).
