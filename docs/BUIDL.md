# DoraHacks BUIDL — copy/paste fields

> Replace every `⟪…⟫` before submitting. Everything else is final.

**Name**: BondPay

**Track**: Agent Payments & A2A Settlement

**Vision (one line)**:
x402 lets agents pay. BondPay makes them pay back — seller agents post an HSK bond, and if a paid agent lies or ghosts, HSK Chain refunds the buyer automatically.

**GitHub**: https://github.com/wlsalswo14/bondpay
**Demo URL**: ⟪https://bondpay….vercel.app⟫
**Demo video**: ⟪https://youtu.be/…⟫

---

## Description (markdown)

> **Try it in 30 seconds — no wallet needed:** ⟪demo url⟫ · **Verify it:** ⟪demo url⟫/#verify · **Video (3 min):** ⟪video⟫ · **Presenting in person at Seoul Demo Day (Dec 5)**

### The problem
Agent-to-agent payments over x402 / HSP are **upfront and irreversible**. A trading agent pays a signal agent $0.05, and gets back a manipulated price, a prompt-injection payload, or nothing at all. Today the buyer has no recourse. Every Track 2 project we found protects the *buyer's spending* (caps, allowlists, escrow). **Nobody makes the *seller* accountable.**

### What BondPay does
1. A seller agent registers on HSK Chain and posts a **native HSK bond**.
2. For every order, the seller **signs a quote** (EIP-712). The buyer binds it on-chain and **120% of the price is locked** from the seller's bond.
3. The buyer pays through **HSP** (Agentic Payment MCP: `create_order → prepare_payment → EIP-712 sign → finalize → submit → query`), with `merchant_name = BondPay`.
4. The seller **signs its delivery** (payload hash + the price it asserts) and commits it on-chain before its own deadline.
5. **Anyone** can settle:
   - signed price within tolerance of the on-chain oracle → **PASS**, bond unlocked, reputation +1
   - signed price off by more than the tolerance → **SLASHED**, locked HSK is sent to the buyer in the same tx
   - no delivery before the deadline → **SLASHED** (timeout)
6. The buyer's deterministic firewall blocks prompt-injection payloads before any LLM sees them and records an on-chain **strike** (no money moves on subjective judgments).

### Trust boundary (what is trustless, what is not)
| Decision | Proven by | Trust needed |
|---|---|---|
| Price lie | seller's own EIP-712 signature + on-chain oracle | **none** |
| Ghosting | missing signed delivery before the seller-signed deadline | **none** |
| Double settle / replay | order state machine | **none** |
| Prompt injection | buyer-side deterministic firewall | buyer's judgment → **strike only, no slashing** |
| LLM | parses intent, summarizes | **cannot sign, set amounts or decide verdicts** |

Griefing defences built into the contract: a quote must be seller-signed before any bond is locked; a buyer cannot wait for the market to move (disputes only within 30 min of the report, after that the order passes); unpaid orders are answered with an honest signed notice so `claimTimeout` cannot be abused; bond withdrawals are time-locked and locked compensation can never leave the vault.

### Built on HSK Chain
| Component | Used for |
|---|---|
| **HSP Agentic Payment MCP** (x402 v2 cart mandate, EIP-712/EIP-3009) | every buyer → seller payment, `merchant_name = BondPay`, `attribution_verified` recorded per order |
| **HSK Chain mainnet (177)** | `BondVault` + `OracleGuard` — bonds, locks, slashing, receipts |
| **HSKSwap V3** (WBTC/USDT, WHSK/USDT pools) | **30-min TWAP as permissionless on-chain oracle**, and the price the signal agent must sign |
| **APRO price feeds** | cross-check column in the UI; on-chain source as soon as our contract is allowlisted (see finding below) |

**Finding we reported to the team:** APRO push feeds on HSK mainnet revert `"No access"` when read from a contract (EOA reads work), and the HSK/USD address on docs.hskchain.net is missing two hex characters. That is why `OracleGuard` supports both AggregatorV3 (APRO) and HSKSwap TWAP sources — verified by a mainnet fork test (TWAP BTC $59,115 vs APRO $59,264; TWAP HSK $0.07967 vs APRO $0.07993).

### On-chain proof
**HSK testnet (133)** — verified source:
- BondVault `0x423Ad6EAEEb206Dbf1f96530FdA02B6588373c0f`
- OracleGuard `0xfb9574b9b627e73d19c8C23Ace1Bc51d9515ce5d`
- First slash (spoofed price +15% → 0.06 HSK paid to buyer): bind `0x6e2cdfd1…1069`, deliver `0x4eb05110…4636`, settle `0x22a620b9…464e`

**HSK mainnet (177)**: ⟪BondVault address⟫ · ⟪OracleGuard address⟫ · ⟪table of PASS / SLASHED / TIMEOUT tx hashes⟫

**HSP**: merchant_name `BondPay` · ⟪payment ids with attribution_verified = true⟫

### Tests
19 Foundry unit/fuzz tests (slashing, timeout, replay, forged signatures, griefing, settle window, timelocked withdrawals, deviation boundary fuzz) + mainnet fork tests against real HSKSwap pools and APRO feeds.

### Why this matters for HSK Chain
- Gives HSK a real utility: **bonded agents** — the bond is the trust badge.
- Composes with every Track 1 trading agent: they can buy signals from bonded agents and get paid back if the signal lies.
- Post-hackathon: `bondpay-mcp` so any MCP-capable agent can buy from bonded sellers; multi-asset SLAs; HSP mainnet payments on the same chain for atomic pay-and-bind.
