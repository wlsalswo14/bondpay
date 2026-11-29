# BondPay

**x402 lets agents pay. BondPay makes them pay back.**

Seller agents post an HSK bond on HSK Chain. Buyer agents pay upfront through **HSP** (Agentic Payment MCP, x402 v2 / AP2 mandates).
If a paid seller **lies** (its own signed price contradicts the on-chain oracle) or **ghosts** (no signed delivery before its own deadline),
**anyone** can settle and the vault pays the buyer from the seller's bond — in the same transaction. No trusted verifier ever moves money.

Built for **HSK Chain Horizon Hackathon · Seoul** — Track 2: Agent Payments & A2A Settlement.

| | |
|---|---|
| Live demo (no wallet) | ⟪demo url⟫ |
| Video (3 min) | ⟪video url⟫ |
| BUIDL | ⟪dorahacks url⟫ |

---

## How it works

```
Seller registers + posts HSK bond ─────────────────────────────── BondVault (HSK Chain)
        │
Buyer asks for a signal ──► Seller signs Quote (EIP-712: orderId, price, deadline)
        │
Buyer bindOrder(quote, sig) ──► 120% of price locked from bond (HSK, priced by oracle)
        │
Buyer pays via HSP MCP: get_chain_config → create_order(merchant_name=BondPay)
        → prepare_payment → EIP-712 sign → finalize_payment → submit_payment → query_payment
        │                                         attachPayment(orderId, keccak(paymentId))
Seller signs Delivery (payloadHash, reportedPrice, reportedAt) ──► deliver() before deadline
        │
Buyer firewall (schema + prompt-injection rules) ──► flagInjection() = strike only
        │
settle() by anyone ─┬─ |reported − oracle| ≤ 5%  → PASS     (unlock, reputation +1)
                    └─ |reported − oracle| > 5%  → SLASHED  (locked HSK → buyer)
claimTimeout() by anyone after deadline without delivery → SLASHED
```

### Trust boundary
| Decision | Proven by | Trust needed |
|---|---|---|
| Price lie | seller's own EIP-712 signature + on-chain oracle | none |
| Ghosting | no signed delivery before the seller-signed deadline | none |
| Replay / double settle | order state machine | none |
| Prompt injection | buyer-side deterministic firewall | buyer's judgment → **strike only, never slashing** |
| LLM | intent parsing / summaries | no keys, no amounts, no verdicts |

### Griefing defences
- A bond can only be locked by a **seller-signed** quote.
- Disputes against the oracle are only possible within **30 min** of the seller's report; after that the order passes (a buyer can't wait for the market to move).
- `deliver` rejects reports older than 10 min (no back-dating).
- Unpaid orders: the seller answers with a signed honest "UNPAID" notice, so `claimTimeout` can't be abused.
- Bond withdrawals are **time-locked**; locked compensation can never leave the vault.

### Oracle — and a finding
`OracleGuard` normalises prices to 8 decimals and supports two sources per asset:
- **AggregatorV3** (APRO push feeds, or `MockAggregator` on testnet)
- **HSKSwap V3 TWAP** (permissionless): WBTC/USDT `0xd9EA2cE468957Ba49cCC38C4758Ed6ecD561449A`, WHSK/USDT `0x4ff515761864e7838B0AdB8b5b2B8B7A068905dC`, 30-min window

While building we found that **APRO feeds on HSK mainnet revert `"No access"` for contract callers** (EOA reads work), and the HSK/USD address on the HSK docs page is missing two hex characters (correct: `0x86CE42c1b714149Dc3A7b17169EF67b5F78A224b`). We reported both; mainnet uses the HSKSwap TWAP until APRO allowlists `OracleGuard`. Mainnet fork test, 2026-11-28: TWAP BTC $59,115.66 vs APRO $59,263.98 · TWAP HSK $0.079669 vs APRO $0.079928.

---

## Deployments

### HSK testnet (133) — source verified
| Contract | Address |
|---|---|
| BondVault | [`0x423Ad6EAEEb206Dbf1f96530FdA02B6588373c0f`](https://testnet-explorer.hskchain.net/address/0x423Ad6EAEEb206Dbf1f96530FdA02B6588373c0f) |
| OracleGuard | [`0xfb9574b9b627e73d19c8C23Ace1Bc51d9515ce5d`](https://testnet-explorer.hskchain.net/address/0xfb9574b9b627e73d19c8C23Ace1Bc51d9515ce5d) |
| BTC/USD mock feed | [`0x48743B729446d929C6dc7BbFF0e2285AB8395552`](https://testnet-explorer.hskchain.net/address/0x48743B729446d929C6dc7BbFF0e2285AB8395552) |
| HSK/USD mock feed | [`0xd300dCB0491aeC9B9e08A673C898C159eE484299`](https://testnet-explorer.hskchain.net/address/0xd300dCB0491aeC9B9e08A673C898C159eE484299) |

Testnet uses mock feeds because APRO's testnet BTC feed is ~7 months stale and HSKSwap testnet pools have no liquidity. Testnet HSK has no market price, so the mock values it at $1.

First on-chain slash (spoofed +15% → 0.06 HSK to buyer):
[bind](https://testnet-explorer.hskchain.net/tx/0x6e2cdfd166f4ad65419baae212df5ab3816980d3cf22e0b4bca6d5ee7e921069) ·
[deliver](https://testnet-explorer.hskchain.net/tx/0x4eb0511075f02cf7a596e309b279ae0977e48ff8b4df279874e32b9243714636) ·
[settle → Slashed](https://testnet-explorer.hskchain.net/tx/0x22a620b9341b3986a2ecb714c2cd9c077da0f1d41a205a26fdbe6f1282cc464e)

### HSK mainnet (177)
⟪pending — needs ~15 HSK for deployment + demo orders⟫

---

## Repo layout
```
contracts/   Foundry: BondVault, OracleGuard, MockAggregator, tests, deploy + verify scripts
agent/       Node + TypeScript: HSP MCP client, SignalDesk (seller), TraderBot (buyer), firewall, API
web/         Vite + React: "Try It" (no wallet) and "Verify It" (public ledger)
shared/      ABIs and deployment addresses used by agent and web
docs/        BUIDL text, video script, pitch
SPEC.md      contract ⇄ agent ⇄ web interface
```

## Contracts
```bash
cd contracts
forge test                                                    # 19 unit + fuzz tests
forge test --match-contract ForkMainnet --fork-url https://mainnet.hsk.xyz -vv   # real HSKSwap TWAP + APRO

# testnet (mock oracle)
ORACLE_MODE=mock HSK_PRICE8=100000000 forge script script/Deploy.s.sol --rpc-url hsk_testnet --broadcast --private-key $DEPLOYER_PK
# mainnet (HSKSwap TWAP oracle)
ORACLE_MODE=twap forge script script/Deploy.s.sol --rpc-url hsk --broadcast --private-key $DEPLOYER_PK
# verify (Blockscout rejects big payloads, so this flattens + strips comments)
script/verify.sh BondVault <addr> <ctorArgsHex> hsk.blockscout.com
```
Addresses are written to `shared/deployments/<chainId>.json`.

## Agent + web
Node 24 + TypeScript (viem, zod, `@modelcontextprotocol/sdk`, built-in `node:sqlite`) and Vite + React. The agent server also serves the web build, so one URL hosts everything.

```bash
cd agent
npm install && (cd ../web && npm install)
cp .env.example .env          # or: npm run import-keys  (copies keys from contracts/.env)
npm run demo                  # builds web, serves UI at http://localhost:8787 and API at /api
bash scripts/tunnel.sh        # free public https URL via cloudflared quick tunnel
npm run run:once -- spoof     # CLI run: honest | spoof | ghost | inject
npm run recycle               # demo funding: buyer's slash proceeds → seller → bond
npm run hsp:probe             # dumps live HSP MCP tool schemas once our IP is allowlisted
npm test                      # 21 tests (firewall, EIP-712 parity with the contract, HSP flow vs a local fake MCP server)
```

| Module | Role |
|---|---|
| `src/seller` — **SignalDesk** | signs EIP-712 quotes and deliveries; modes honest / spoof (+15%) / ghost / inject; submits `deliver` itself; answers unpaid orders with a signed `UNPAID` notice |
| `src/buyer` — **TraderBot** | quote → `bindOrder` → HSP pay → `attachPayment` → firewall → `settle` / `claimTimeout` / `flagInjection` |
| `hsp/` | HSP Agentic Payment MCP client (Streamable HTTP): `get_chain_config → create_order → prepare_payment → EIP-712 sign → finalize_payment → submit_payment → query_payment` (15 s polling, re-sign on 5-min expiry / 30043), `merchant_name = BondPay`, records `attribution_verified`. Reads tool schemas from `listTools` at runtime. `HSP_MODE=auto` falls back to clearly labelled simulation when the endpoint returns 403 |
| firewall | zod schema + deterministic prompt-injection rules; evidence hash goes on-chain as a strike |
| keeper | testnet only: pushes BTC/USD to the mock feed from a public API; HSK fixed at $1 |
| optional LLM | Gemini free tier (`GEMINI_API_KEY`) writes the one-line summary; never signs or decides |

API: `GET /api/status`, `POST /api/run {scenario}`, `GET /api/run/:id`, `GET /api/ledger` (see `SPEC.md`, `SPEC_CHANGES.md`).

## Honesty notes
- HSP payments run on the HSP QA network (Sepolia test USDC) while contracts live on HSK Chain — the configuration explicitly allowed by the organizers (Q&A Q30).
- If the HSP allowlist is not active, the UI labels every HSP step **"simulated — HSP allowlist pending"** and never shows a fake hash.
- Demo wallets are owned by the team; slashed HSK flows back to the seller via a recycle script so the public demo can keep running.

## License
MIT
