import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  nonceManager,
  parseEventLogs,
  BaseError,
  ContractFunctionRevertedError,
  type Address,
  type Hex,
  type LocalAccount,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { VAULT_ABI, ORACLE_ABI, bondVaultAbi } from "./abi.ts";
import { env, EXPLORER } from "./config.ts";
import type { Delivery, Quote } from "./eip712.ts";

export type AgentView = {
  operator: Address;
  signer: Address;
  payTo: Address;
  maxDeviationBps: number;
  slaSeconds: number;
  bond: bigint;
  locked: bigint;
  passed: bigint;
  slashed: bigint;
  strikes: bigint;
  metadataURI: string;
};

export type OrderView = {
  agentId: bigint;
  buyer: Address;
  asset: Hex;
  amountUsdCents: bigint;
  deadline: bigint;
  lockedHsk: bigint;
  state: number;
  payloadHash: Hex;
  reportedPrice: bigint;
  reportedAt: bigint;
  paymentRef: Hex;
};

export type DecodedEvent = { eventName: string; args: Record<string, unknown> };
export type TxResult = { hash: Hex; gasCostWei: bigint; events: DecodedEvent[] };

export interface ChainReader {
  readonly chainId: number;
  readonly vault: Address;
  oracleAddress(): Promise<Address>;
  blockTime(): Promise<bigint>;
  getAgent(agentId: bigint): Promise<AgentView>;
  getOrder(orderId: Hex): Promise<OrderView>;
  oraclePrice(asset: Hex): Promise<{ price8: bigint; updatedAt: bigint }>;
  quoteCompensationHsk(amountUsdCents: bigint): Promise<bigint>;
  balance(addr: Address): Promise<bigint>;
  hashQuoteOnChain?(q: Quote): Promise<Hex>;
  hashDeliveryOnChain?(d: Delivery): Promise<Hex>;
}

export interface ChainWriter {
  readonly address: Address;
  bindOrder(q: Quote, sig: Hex): Promise<TxResult>;
  attachPayment(orderId: Hex, paymentRef: Hex): Promise<TxResult>;
  deliver(d: Delivery, sig: Hex): Promise<TxResult>;
  settle(orderId: Hex): Promise<TxResult>;
  claimTimeout(orderId: Hex): Promise<TxResult>;
  flagInjection(orderId: Hex, evidenceHash: Hex): Promise<TxResult>;
}

export type BondPayChain = { reader: ChainReader; buyer: ChainWriter; seller: ChainWriter };

const accountCache = new Map<string, LocalAccount>();
/** One account object (and nonce manager) per key, so the keeper and the buyer never race on nonces. */
export function accountFromPk(pk: Hex): LocalAccount {
  const k = pk.toLowerCase();
  let a = accountCache.get(k);
  if (!a) {
    a = privateKeyToAccount(pk, { nonceManager });
    accountCache.set(k, a);
  }
  return a;
}

export function hskChain(chainId = env.CHAIN_ID, rpcUrl = env.RPC_URL) {
  return defineChain({
    id: chainId,
    name: chainId === 177 ? "HSK Chain" : chainId === 133 ? "HSK Chain Testnet" : `chain-${chainId}`,
    nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
    blockExplorers: EXPLORER ? { default: { name: "Explorer", url: EXPLORER } } : undefined,
  });
}

let _public: PublicClient | undefined;
export function publicClient(): PublicClient {
  if (!_public) {
    _public = createPublicClient({ chain: hskChain(), transport: http(env.RPC_URL, { retryCount: 3, timeout: 30_000 }) }) as PublicClient;
  }
  return _public;
}

/** Best-effort human readable revert reason. */
export function revertReason(e: unknown): string {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (r instanceof ContractFunctionRevertedError) {
      const name = r.data?.errorName ?? r.reason ?? "reverted";
      const args = r.data?.args?.length ? `(${r.data.args.map(String).join(", ")})` : "";
      return `${name}${args}`;
    }
    return e.shortMessage;
  }
  return (e as Error)?.message ?? String(e);
}

export class ViemReader implements ChainReader {
  readonly chainId: number;
  constructor(
    readonly vault: Address,
    private readonly pc: PublicClient = publicClient(),
  ) {
    this.chainId = env.CHAIN_ID;
  }
  private _oracle?: Address;
  async oracleAddress(): Promise<Address> {
    if (!this._oracle) {
      this._oracle = (await this.pc.readContract({ address: this.vault, abi: bondVaultAbi, functionName: "oracle" })) as Address;
    }
    return this._oracle;
  }
  async blockTime(): Promise<bigint> {
    const b = await this.pc.getBlock({ blockTag: "latest" });
    return b.timestamp;
  }
  async getAgent(agentId: bigint): Promise<AgentView> {
    const r = await this.pc.readContract({ address: this.vault, abi: bondVaultAbi, functionName: "agents", args: [agentId] });
    const [operator, signer, payTo, maxDeviationBps, slaSeconds, bond, locked, passed, slashed, strikes, metadataURI] = r;
    return { operator, signer, payTo, maxDeviationBps, slaSeconds, bond, locked, passed, slashed, strikes, metadataURI };
  }
  async getOrder(orderId: Hex): Promise<OrderView> {
    const r = await this.pc.readContract({ address: this.vault, abi: bondVaultAbi, functionName: "orders", args: [orderId] });
    const [agentId, buyer, asset, amountUsdCents, deadline, lockedHsk, state, payloadHash, reportedPrice, reportedAt, paymentRef] = r;
    return { agentId, buyer, asset, amountUsdCents, deadline, lockedHsk, state, payloadHash, reportedPrice, reportedAt, paymentRef };
  }
  async oraclePrice(asset: Hex) {
    const oracle = await this.oracleAddress();
    const [price8, updatedAt] = await this.pc.readContract({ address: oracle, abi: ORACLE_ABI, functionName: "price", args: [asset] });
    return { price8, updatedAt };
  }
  async quoteCompensationHsk(amountUsdCents: bigint): Promise<bigint> {
    return this.pc.readContract({ address: this.vault, abi: bondVaultAbi, functionName: "quoteCompensationHsk", args: [amountUsdCents] });
  }
  async balance(addr: Address): Promise<bigint> {
    return this.pc.getBalance({ address: addr });
  }
  async hashQuoteOnChain(q: Quote): Promise<Hex> {
    return this.pc.readContract({ address: this.vault, abi: bondVaultAbi, functionName: "hashQuote", args: [q] });
  }
  async hashDeliveryOnChain(d: Delivery): Promise<Hex> {
    return this.pc.readContract({ address: this.vault, abi: bondVaultAbi, functionName: "hashDelivery", args: [d] });
  }
}

export class ViemWriter implements ChainWriter {
  readonly address: Address;
  private readonly wc;
  constructor(
    private readonly vault: Address,
    private readonly account: LocalAccount,
    private readonly pc: PublicClient = publicClient(),
  ) {
    this.address = account.address;
    this.wc = createWalletClient({ account, chain: hskChain(), transport: http(env.RPC_URL, { retryCount: 2, timeout: 30_000 }) });
  }

  private async send(functionName: string, args: readonly unknown[]): Promise<TxResult> {
    let request;
    try {
      const sim = await this.pc.simulateContract({
        address: this.vault,
        abi: VAULT_ABI,
        functionName: functionName as never,
        args: args as never,
        account: this.account,
      });
      request = sim.request;
    } catch (e) {
      throw new Error(`${functionName} would revert: ${revertReason(e)}`);
    }
    const hash = await this.wc.writeContract(request as never);
    const receipt = await this.pc.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (receipt.status !== "success") throw new Error(`${functionName} tx ${hash} reverted`);
    const events = parseEventLogs({ abi: bondVaultAbi, logs: receipt.logs }).map((l) => ({
      eventName: l.eventName as string,
      args: l.args as unknown as Record<string, unknown>,
    }));
    const gasCostWei = receipt.gasUsed * (receipt.effectiveGasPrice ?? 0n);
    return { hash, gasCostWei, events };
  }

  bindOrder(q: Quote, sig: Hex) {
    return this.send("bindOrder", [q, sig]);
  }
  attachPayment(orderId: Hex, paymentRef: Hex) {
    return this.send("attachPayment", [orderId, paymentRef]);
  }
  deliver(d: Delivery, sig: Hex) {
    return this.send("deliver", [d, sig]);
  }
  settle(orderId: Hex) {
    return this.send("settle", [orderId]);
  }
  claimTimeout(orderId: Hex) {
    return this.send("claimTimeout", [orderId]);
  }
  flagInjection(orderId: Hex, evidenceHash: Hex) {
    return this.send("flagInjection", [orderId, evidenceHash]);
  }
}

export function makeViemChain(vault: Address, buyerPk: Hex, sellerPk: Hex): BondPayChain {
  const pc = publicClient();
  return {
    reader: new ViemReader(vault, pc),
    buyer: new ViemWriter(vault, accountFromPk(buyerPk), pc),
    seller: new ViemWriter(vault, accountFromPk(sellerPk), pc),
  };
}
