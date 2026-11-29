# BondPay — Shared Spec (contract ⇄ agent ⇄ web)

> Single source of truth shared by the contracts owner (Claude main) and the agent/web owner (subagent).
> If you need to change anything here, write it in `SPEC_CHANGES.md` instead of silently diverging.

One-liner: **"x402 lets agents pay. BondPay makes them pay back."**
Seller agents post an HSK bond on HSK Chain. Buyer agents pay upfront via HSP (x402 / AP2 mandates).
If the seller lies (signed price deviates from the on-chain oracle) or ghosts (no signed delivery before deadline),
anyone can trigger settlement and the vault pays the buyer from the bond. No trusted verifier moves money.

## Repo layout

```
bondpay/
  SPEC.md                 ← this file
  contracts/              ← Claude main (Foundry). ABIs exported to shared/abi/
  shared/abi/BondVault.json, OracleGuard.json   (plain ABI arrays)
  shared/deployments/<chainId>.json             ({ BondVault, OracleGuard, feeds: {BTC_USD, HSK_USD}, agentId, deployBlock })
  agent/                  ← subagent (Node 24 + TypeScript + viem)
  web/                    ← subagent (Vite + React + Tailwind, static, deploy to Vercel)
  docs/                   ← Claude main (README parts, BUIDL text, video script, pitch)
```

## Chains

| | HSK mainnet | HSK testnet |
|---|---|---|
| chainId | 177 | 133 |
| RPC | https://mainnet.hsk.xyz | https://testnet.hsk.xyz |
| Explorer | https://hsk.blockscout.com | https://testnet-explorer.hsk.xyz |

Code must work on both by changing env only (`CHAIN_ID`, `RPC_URL`). HSP payment runs on whatever network
`get_chain_config` returns (QA = Sepolia Circle USDC `0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238`) — allowed by official Q&A Q30.

## Asset keys

`bytes32 asset = keccak256(bytes("BTC/USD"))` or `keccak256(bytes("HSK/USD"))`.
Prices use **8 decimals** (e.g. BTC $97,123.45 → `9712345000000`).

## Contract: `BondVault` (Solidity 0.8.24)

### EIP-712 domain
`name = "BondPay"`, `version = "1"`, `chainId`, `verifyingContract = BondVault address`.

### Typed data
```
Quote(bytes32 orderId,uint256 agentId,address buyer,bytes32 asset,uint256 amountUsdCents,uint64 deadline)
Delivery(bytes32 orderId,bytes32 payloadHash,uint256 reportedPrice,uint64 reportedAt)
```
- Both are signed by the agent's registered `signer` key.
- `orderId`: random bytes32 chosen by the seller when quoting.
- `deadline`: unix seconds; seller must have `deliver` mined before it.
- `payloadHash = keccak256(utf8 bytes of the exact JSON body the seller returned)`.
- `reportedPrice`: the reference price (8 decimals) the seller asserts in that payload for `asset`.

### Enums
```
enum OrderState { None, Bound, Delivered, Passed, Slashed }   // 0..4
enum SlashReason { PriceDeviation, Timeout }                  // 0..1
```

### Functions
```solidity
function registerAgent(address signer, address payTo, uint16 maxDeviationBps, uint32 slaSeconds, string calldata metadataURI) external returns (uint256 agentId);
function depositBond(uint256 agentId) external payable;
function requestWithdraw(uint256 agentId, uint256 amount) external;        // operator only
function executeWithdraw(uint256 agentId) external;                        // operator only, after WITHDRAW_DELAY, amount <= free bond
function bindOrder(Quote calldata q, bytes calldata sellerSig) external;   // msg.sender must equal q.buyer; locks compensation in HSK
function attachPayment(bytes32 orderId, bytes32 paymentRef) external;      // buyer only, emits evidence of HSP payment (keccak256 of HSP payment id)
function deliver(Delivery calldata d, bytes calldata sellerSig) external;  // anyone may submit (normally the seller), before deadline
function settle(bytes32 orderId) external;                                 // anyone; Delivered → Passed or Slashed(PriceDeviation)
function claimTimeout(bytes32 orderId) external;                           // anyone; Bound && now > deadline → Slashed(Timeout)
function flagInjection(bytes32 orderId, bytes32 evidenceHash) external;    // buyer only, once per order; strike only, no money moves

// views
function agents(uint256 agentId) external view returns (address operator, address signer, address payTo, uint16 maxDeviationBps, uint32 slaSeconds, uint256 bond, uint256 locked, uint64 passed, uint64 slashed, uint64 strikes, string memory metadataURI);
function orders(bytes32 orderId) external view returns (uint256 agentId, address buyer, bytes32 asset, uint256 amountUsdCents, uint64 deadline, uint256 lockedHsk, OrderState state, bytes32 payloadHash, uint256 reportedPrice, uint64 reportedAt, bytes32 paymentRef);
function freeBond(uint256 agentId) external view returns (uint256);
function quoteCompensationHsk(uint256 amountUsdCents) external view returns (uint256 hskWei);   // amountUsdCents * COMPENSATION_BPS / 10000 converted at HSK/USD
function hashQuote(Quote calldata q) external view returns (bytes32);      // EIP-712 digest helper
function hashDelivery(Delivery calldata d) external view returns (bytes32);
function oracle() external view returns (address);
function nextAgentId() external view returns (uint256);
```
Constants: `COMPENSATION_BPS = 12000` (120%), `WITHDRAW_DELAY = 10 minutes` (demo), `maxStaleness` = 26 hours, owner-settable on OracleGuard (settle reverts `StalePrice` if `block.timestamp - updatedAt > maxStaleness`). Note: APRO HSK mainnet feeds are push-on-2%-deviation or 24h heartbeat, so the on-chain price may lag the market by up to ~2%; that is why the demo tolerance is 5%, `MIN_LOCK = 0.01 HSK` floor.

### Events
```solidity
event AgentRegistered(uint256 indexed agentId, address indexed operator, address signer, address payTo, uint16 maxDeviationBps, uint32 slaSeconds, string metadataURI);
event BondDeposited(uint256 indexed agentId, uint256 amount, uint256 newBond);
event WithdrawRequested(uint256 indexed agentId, uint256 amount, uint64 availableAt);
event BondWithdrawn(uint256 indexed agentId, uint256 amount);
event OrderBound(bytes32 indexed orderId, uint256 indexed agentId, address indexed buyer, bytes32 asset, uint256 amountUsdCents, uint64 deadline, uint256 lockedHsk);
event PaymentAttached(bytes32 indexed orderId, bytes32 paymentRef);
event Delivered(bytes32 indexed orderId, bytes32 payloadHash, uint256 reportedPrice, uint64 reportedAt);
event Passed(bytes32 indexed orderId, uint256 indexed agentId, uint256 oraclePrice, uint256 reportedPrice, uint256 deviationBps);
event Slashed(bytes32 indexed orderId, uint256 indexed agentId, address indexed buyer, uint8 reason, uint256 compensationHsk, uint256 oraclePrice, uint256 reportedPrice, uint256 deviationBps);
event Strike(bytes32 indexed orderId, uint256 indexed agentId, bytes32 evidenceHash);
```
For Timeout slashes `oraclePrice/reportedPrice/deviationBps` are 0.

## Contract: `OracleGuard`
```solidity
function setFeed(bytes32 asset, address feed) external;            // owner
function setMaxStaleness(uint256 seconds_) external;              // owner
function price(bytes32 asset) external view returns (uint256 price8, uint256 updatedAt); // reads AggregatorV3-style latestRoundData, scales to 8 decimals, reverts if <= 0
function deviationBps(bytes32 asset, uint256 reported8) external view returns (uint256 bps, uint256 oracle8, uint256 updatedAt);
function usdCentsToHsk(uint256 usdCents) external view returns (uint256 hskWei);   // uses HSK/USD feed
```
Mainnet feeds = APRO push feeds (AggregatorV3-compatible, 8 decimals, verified on-chain 2026-11-28): BTC/USD `0x204ED500ab56A2E19B051561258E3A45c850360F`, HSK/USD `0x86CE42c1b714149Dc3A7b17169EF67b5F78A224b` (HSK docs page has a typo; this is the APRO-docs address, verified `description()=="HSK/USD"`). Testnet APRO BTC feed is ~7 months stale and has no HSK/USD → testnet uses MockAggregator. On testnet, if APRO has no feed, a `MockAggregator` is deployed and
updated by `agent` keeper from a public price API; UI must label it **"testnet mock oracle"**.

## Agent backend ⇄ Web API (HTTP JSON, CORS open)

Base URL from `VITE_API_URL`.

- `GET /api/status` →
  `{ chainId, explorer, vault, oracle, hspMode: "live"|"mock", merchantName, agent: { id, signer, payTo, bondHsk, lockedHsk, freeHsk, passed, slashed, strikes, maxDeviationBps, slaSeconds }, buyer: { address, hskBalance, usdcBalance }, oracle: { BTC_USD, HSK_USD, updatedAt, mock: boolean } }`
- `POST /api/run` body `{ scenario: "honest"|"spoof"|"ghost"|"inject" }` → `{ runId }` (rate limit: 1/min per IP, daily cap; on cap return 429 `{ replay: true }`)
- `GET /api/run/:runId` →
  `{ runId, scenario, orderId, status: "running"|"done"|"failed", steps: Step[], result?: { verdict: "PASS"|"SLASHED_PRICE"|"SLASHED_TIMEOUT"|"BLOCKED_INJECTION", compensationHsk?, oraclePrice?, reportedPrice?, deviationBps?, buyerHskDelta? } }`
  `Step = { key, label, status: "pending"|"running"|"done"|"failed"|"skipped", detail?, txHash?, link? }`
  Step keys in order: `quote, bind, hsp_order, hsp_sign, hsp_submit, hsp_confirm, deliver, firewall, settle`
  (`ghost`: `deliver` skipped, `settle` is `claimTimeout` after deadline; `inject`: firewall fails → `flagInjection`, then settle still runs on price.)
- `GET /api/ledger` → `LedgerRow[]` newest first:
  `{ orderId, scenario, verdict, hspMode, hspPaymentId?, attributionVerified?, hspTxHash?, hspExplorer?, oraclePrice?, reportedPrice?, deviationBps?, compensationHsk?, bindTx, deliverTx?, settleTx, createdAt }`

Demo agent config: `maxDeviationBps = 500` (5%), `slaSeconds = 45`, payment `$0.10` (10 cents), spoof = +15%.

## Honesty rules (judges check these)
- Never display a fake tx hash. If HSP is in mock mode, every HSP step says **"simulated — HSP allowlist pending"** and ledger rows carry `hspMode: "mock"`.
- `MERCHANT_NAME` is defined in exactly one constant (default `BondPay`).
- LLM (optional, Gemini free tier) only parses intent / summarizes. It never signs, chooses amounts beyond the user cap, or decides verdicts.
- No secrets in git. `.env.example` only.

## UPDATE 2026-11-28 23:xx — oracle source (supersedes the OracleGuard section above where they differ)
- Finding (verified by mainnet fork test): **APRO feeds on HSK mainnet revert `"No access"` when read by a contract** (access-list; EOA reads work). So on-chain settlement cannot use APRO until APRO allowlists our OracleGuard (requested).
- `OracleGuard` therefore supports two source kinds per asset:
  - `setFeed(asset, feed)` → AggregatorV3 (APRO, or MockAggregator on testnet)
  - `setTwapSource(asset, pool, base, quote, window)` → **HSKSwap V3 pool TWAP**, permissionless. Mainnet default: 30-min TWAP.
    - BTC/USD: WBTC/USDT 0.3% pool `0xd9EA2cE468957Ba49cCC38C4758Ed6ecD561449A`
    - HSK/USD: WHSK/USDT 0.3% pool `0x4ff515761864e7838B0AdB8b5b2B8B7A068905dC`
  - Fork-test 2026-11-28: TWAP BTC $59,115.66 vs APRO $59,263.98; TWAP HSK $0.079669 vs APRO $0.079928.
  - view `sources(asset)` → `(uint8 kind, address target, address base, address quote, uint8 baseDecimals, uint8 quoteDecimals, uint32 window)`; kind 1=Aggregator, 2=HskSwapTwap. (`feeds(asset)` no longer exists.)
- **Honest seller must report the HSKSwap price** (spot via pool slot0 or QuoterV2, or the same TWAP read with eth_call) — product framing: "SignalDesk sells HSKSwap execution signals; the reference price it signs is the HSKSwap price you'd trade at". Off-chain UI may additionally show the APRO price (EOA read via eth_call works) as a cross-check column.
- Testnet: MockAggregator for both assets (HSKSwap testnet pools have no liquidity).
- BondVault extra rules: `deliver` requires `reportedAt <= now` and `now - reportedAt <= 10 min` (`StaleReport`). `settle` after `reportedAt + 30 min` always passes (anti "wait for market to move" griefing). Unpaid-order defence: seller answers unpaid orders with a signed honest delivery (payloadHash of `"UNPAID"`), so `claimTimeout` cannot be abused.
