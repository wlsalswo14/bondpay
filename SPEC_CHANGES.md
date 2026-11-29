# SPEC changes / clarifications (agent + web side)

1. **`GET /api/status` key collision.** SPEC lists both `oracle` (address) and `oracle: {BTC_USD, …}`.
   JSON cannot hold both → `oracle` is the object, the address is `oracleAddress` (also `oracle.address`).
   Extra fields: `hspReason`, `paymentUsd`, `spoofBps`, `queued`, `agent.name/operator/metadataURI`, `buyer.name`,
   `oracle.source` (e.g. "testnet mock oracle — testnet HSK valued at $1"), `oracle.apro` (mainnet EOA cross-check only).
2. **Units.** `compensationHsk`, `buyerHskDelta`, `bondHsk`, `lockedHsk`, `freeHsk`, `hskBalance` are decimal HSK
   strings (≤6 decimals). `oraclePrice` / `reportedPrice` are 8-decimal integer strings. `deviationBps` is a number.
   `buyerHskDelta` = buyer balance change across the settle/claimTimeout tx (includes that tx's gas).
3. **`hspPaymentId` = HSP `payment_request_id`.** `attachPayment(orderId, keccak256(utf8(payment_request_id)))`.
   In mock mode `attachPayment` is **not** called (no real payment id exists, so nothing is put on-chain);
   the step detail says so.
4. **Extra ledger fields:** `hspStatus`, `attachTx`, `strikeTx`, `chainId`, `runId`.
   `GET /api/run/:id` adds `hspMode`, `error`, `result.onchainOutcome` (contract event), `result.summary`,
   `result.summarySource` (`rules`|`gemini`), `result.firewall`, `result.hsp`.
5. **Verdict source.** `PASS`/`SLASHED_*` come only from the `Passed`/`Slashed` events of the settle/claimTimeout tx.
   `BLOCKED_INJECTION` is shown when the firewall blocked (strike recorded); the on-chain price outcome is still
   reported in `result.onchainOutcome`.
6. **Deadline.** Quote `deadline = latest block time + slaSeconds` in mock mode; in live HSP mode
   `+ HSP_CONFIRM_BUDGET_SEC + 120 s` so the seller can wait for the HSP payment to be included before delivering.
7. **Payment amount.** `PAYMENT_CENTS` env (default 5 = $0.05; `PAYMENT_USD_CENTS` accepted as alias).
8. **Honest price.** SignalDesk signs `OracleGuard.price(asset)` read by eth_call (HSKSwap TWAP on mainnet,
   MockAggregator on testnet). CoinGecko is used only for the 24 h direction field and for the testnet keeper
   (BTC only; HSK/USD held at $1 on testnet).
9. **429 bodies.** Daily cap → `{error:"daily_cap", replay:true}`; per-IP minute limit → `{error:"rate_limited",
   replay:false, retryAfterSec}`; queue full → `{error:"busy", replay:true}`. Web shows the latest recorded real run of
   that scenario, labelled as a replay.
10. **Hosting.** The agent server also serves `web/dist` at `/` (API under `/api`); web `VITE_API_URL` defaults to
    same-origin.
