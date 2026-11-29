import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseAbi, toFunctionSelector, toEventSelector, type Abi, type AbiFunction, type AbiEvent } from "viem";
import { SHARED_DIR } from "./config.ts";

/**
 * Typed ABIs written from SPEC.md / contracts/src. At runtime we prefer the
 * exported ABI in bondpay/shared/abi/*.json when it exists (see `runtimeAbi`),
 * and `checkSharedAbi` verifies the two agree on every selector we use.
 */
export const bondVaultAbi = parseAbi([
  "struct Quote { bytes32 orderId; uint256 agentId; address buyer; bytes32 asset; uint256 amountUsdCents; uint64 deadline; }",
  "struct Delivery { bytes32 orderId; bytes32 payloadHash; uint256 reportedPrice; uint64 reportedAt; }",
  "function registerAgent(address signer, address payTo, uint16 maxDeviationBps, uint32 slaSeconds, string metadataURI) returns (uint256 agentId)",
  "function depositBond(uint256 agentId) payable",
  "function requestWithdraw(uint256 agentId, uint256 amount)",
  "function executeWithdraw(uint256 agentId)",
  "function bindOrder(Quote q, bytes sellerSig)",
  "function attachPayment(bytes32 orderId, bytes32 paymentRef)",
  "function deliver(Delivery d, bytes sellerSig)",
  "function settle(bytes32 orderId)",
  "function claimTimeout(bytes32 orderId)",
  "function flagInjection(bytes32 orderId, bytes32 evidenceHash)",
  "function agents(uint256 agentId) view returns (address operator, address signer, address payTo, uint16 maxDeviationBps, uint32 slaSeconds, uint256 bond, uint256 locked, uint64 passed, uint64 slashed, uint64 strikes, string metadataURI)",
  "function orders(bytes32 orderId) view returns (uint256 agentId, address buyer, bytes32 asset, uint256 amountUsdCents, uint64 deadline, uint256 lockedHsk, uint8 state, bytes32 payloadHash, uint256 reportedPrice, uint64 reportedAt, bytes32 paymentRef)",
  "function freeBond(uint256 agentId) view returns (uint256)",
  "function quoteCompensationHsk(uint256 amountUsdCents) view returns (uint256 hskWei)",
  "function hashQuote(Quote q) view returns (bytes32)",
  "function hashDelivery(Delivery d) view returns (bytes32)",
  "function oracle() view returns (address)",
  "function nextAgentId() view returns (uint256)",
  "event AgentRegistered(uint256 indexed agentId, address indexed operator, address signer, address payTo, uint16 maxDeviationBps, uint32 slaSeconds, string metadataURI)",
  "event BondDeposited(uint256 indexed agentId, uint256 amount, uint256 newBond)",
  "event OrderBound(bytes32 indexed orderId, uint256 indexed agentId, address indexed buyer, bytes32 asset, uint256 amountUsdCents, uint64 deadline, uint256 lockedHsk)",
  "event PaymentAttached(bytes32 indexed orderId, bytes32 paymentRef)",
  "event Delivered(bytes32 indexed orderId, bytes32 payloadHash, uint256 reportedPrice, uint64 reportedAt)",
  "event Passed(bytes32 indexed orderId, uint256 indexed agentId, uint256 oraclePrice, uint256 reportedPrice, uint256 deviationBps)",
  "event Slashed(bytes32 indexed orderId, uint256 indexed agentId, address indexed buyer, uint8 reason, uint256 compensationHsk, uint256 oraclePrice, uint256 reportedPrice, uint256 deviationBps)",
  "event Strike(bytes32 indexed orderId, uint256 indexed agentId, bytes32 evidenceHash)",
  "error NotOperator()",
  "error NotBuyer()",
  "error UnknownAgent()",
  "error BadParams()",
  "error BadSignature()",
  "error BadState(uint8 state)",
  "error Expired()",
  "error NotExpired()",
  "error InsufficientFreeBond(uint256 free, uint256 needed)",
  "error StaleReport()",
  "error WithdrawNotReady()",
  "error AlreadySet()",
  "error TransferFailed()",
  "error StalePrice(uint256 updatedAt)",
  "error NoFeed(bytes32 asset)",
  "error BadPrice()",
]);

export const oracleGuardAbi = parseAbi([
  "function price(bytes32 asset) view returns (uint256 price8, uint256 updatedAt)",
  "function deviationBps(bytes32 asset, uint256 reported8) view returns (uint256 bps, uint256 oracle8, uint256 updatedAt)",
  "function usdCentsToHsk(uint256 usdCents) view returns (uint256 hskWei)",
  "function sources(bytes32 asset) view returns (uint8 kind, address target, address base, address quote, uint8 baseDecimals, uint8 quoteDecimals, uint32 window)",
  "function maxStaleness() view returns (uint256)",
  "function setFeed(bytes32 asset, address feed)",
  "error NoFeed(bytes32 asset)",
  "error BadPrice()",
  "error StalePrice(uint256 updatedAt)",
]);

export const mockAggregatorAbi = parseAbi([
  "function setAnswer(int256 answer)",
  "function decimals() view returns (uint8)",
  "function description() view returns (string)",
  "function owner() view returns (address)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
]);

function readSharedAbi(name: string): Abi | undefined {
  const p = resolve(SHARED_DIR, "abi", `${name}.json`);
  if (!existsSync(p)) return undefined;
  try {
    const j = JSON.parse(readFileSync(p, "utf8"));
    // Accept a plain ABI array or a Foundry artifact ({ abi: [...] }).
    return (Array.isArray(j) ? j : j.abi) as Abi;
  } catch {
    return undefined;
  }
}

function signatures(abi: Abi): Set<string> {
  const s = new Set<string>();
  for (const item of abi) {
    if (item.type === "function") s.add("f:" + toFunctionSelector(item as AbiFunction));
    if (item.type === "event") s.add("e:" + toEventSelector(item as AbiEvent));
  }
  return s;
}

/** Returns missing selectors (ours that the shared ABI lacks). Empty array = compatible. */
export function checkSharedAbi(name: "BondVault" | "OracleGuard" | "MockAggregator"): { present: boolean; missing: string[] } {
  const shared = readSharedAbi(name);
  if (!shared) return { present: false, missing: [] };
  const local = name === "BondVault" ? bondVaultAbi : name === "OracleGuard" ? oracleGuardAbi : mockAggregatorAbi;
  const have = signatures(shared);
  const missing: string[] = [];
  for (const item of local) {
    if (item.type !== "function" && item.type !== "event") continue;
    const key = item.type === "function" ? "f:" + toFunctionSelector(item) : "e:" + toEventSelector(item);
    if (!have.has(key)) missing.push(`${item.type} ${item.name}`);
  }
  return { present: true, missing };
}

/**
 * Runtime ABI: shared JSON if present and compatible, otherwise our typed copy.
 * Typed as the local ABI so viem keeps full type inference.
 */
function runtimeAbi<T extends Abi>(name: "BondVault" | "OracleGuard" | "MockAggregator", local: T): T {
  const shared = readSharedAbi(name);
  if (!shared) return local;
  const { missing } = checkSharedAbi(name);
  if (missing.length) {
    console.warn(`[abi] shared/abi/${name}.json is missing ${missing.join(", ")} — using local typed ABI`);
    return local;
  }
  // Merge: shared items + our error definitions (in case shared lacks custom errors from OracleGuard).
  const merged = [...shared, ...local.filter((i) => i.type === "error")] as unknown as T;
  return merged;
}

export const VAULT_ABI = runtimeAbi("BondVault", bondVaultAbi);
export const ORACLE_ABI = runtimeAbi("OracleGuard", oracleGuardAbi);
export const MOCK_AGG_ABI = runtimeAbi("MockAggregator", mockAggregatorAbi);

export const OrderState = ["None", "Bound", "Delivered", "Passed", "Slashed"] as const;
export const SlashReason = ["PriceDeviation", "Timeout"] as const;
