import { recoverAddress, keccak256, toHex, type Address, type Hex } from "viem";
import type { AgentView, BondPayChain, ChainReader, ChainWriter, OrderView, TxResult } from "../src/chain.ts";
import { assetKey, hashDelivery, hashQuote, type Delivery, type Quote } from "../src/eip712.ts";

/**
 * In-memory BondVault + OracleGuard model that mirrors contracts/src/BondVault.sol rules
 * (signature checks, deadlines, MAX_REPORT_AGE, settle tolerance, slashing). Tx hashes are
 * deterministic test values that never leave the test process.
 */
export class FakeVault {
  chainId = 133;
  vault: Address = "0x423Ad6EAEEb206Dbf1f96530FdA02B6588373c0f";
  time = 1_800_000_000n;
  prices = new Map<Hex, bigint>([
    [assetKey("BTC/USD"), 5_919_000_000_000n],
    [assetKey("HSK/USD"), 100_000_000n],
  ]);
  balances = new Map<string, bigint>();
  agents = new Map<bigint, AgentView>();
  orders = new Map<Hex, OrderView>();
  strikes: Hex[] = [];
  private nonce = 0;

  constructor(signer: Address) {
    this.agents.set(1n, {
      operator: signer,
      signer,
      payTo: signer,
      maxDeviationBps: 500,
      slaSeconds: 45,
      bond: 10n ** 18n,
      locked: 0n,
      passed: 0n,
      slashed: 0n,
      strikes: 0n,
      metadataURI: "",
    });
  }

  private tx(events: TxResult["events"]): TxResult {
    this.time += 2n;
    return { hash: keccak256(toHex(`fake-tx-${this.nonce++}`)), gasCostWei: 0n, events };
  }

  lockFor(cents: bigint): bigint {
    const hsk = (((cents * 12000n) / 10000n) * 10n ** 24n) / this.prices.get(assetKey("HSK/USD"))!;
    return hsk < 10n ** 16n ? 10n ** 16n : hsk;
  }

  reader(): ChainReader {
    const v = this;
    return {
      chainId: v.chainId,
      vault: v.vault,
      oracleAddress: async () => "0xfb9574b9b627e73d19c8C23Ace1Bc51d9515ce5d",
      blockTime: async () => v.time,
      getAgent: async (id) => ({ ...v.agents.get(id)! }),
      getOrder: async (id) => ({ ...v.orders.get(id)! }),
      oraclePrice: async (asset) => ({ price8: v.prices.get(asset)!, updatedAt: v.time }),
      quoteCompensationHsk: async (c) => v.lockFor(c),
      balance: async (a) => v.balances.get(a.toLowerCase()) ?? 0n,
    };
  }

  writer(from: Address): ChainWriter {
    const v = this;
    const credit = (a: Address, x: bigint) => v.balances.set(a.toLowerCase(), (v.balances.get(a.toLowerCase()) ?? 0n) + x);
    return {
      address: from,
      async bindOrder(q: Quote, sig: Hex) {
        if (from.toLowerCase() !== q.buyer.toLowerCase()) throw new Error("NotBuyer");
        const a = v.agents.get(q.agentId)!;
        if (v.orders.has(q.orderId)) throw new Error("BadState");
        if (q.deadline <= v.time) throw new Error("Expired");
        const signer = await recoverAddress({ hash: hashQuote(v.chainId, v.vault, q), signature: sig });
        if (signer.toLowerCase() !== a.signer.toLowerCase()) throw new Error("BadSignature");
        const lock = v.lockFor(q.amountUsdCents);
        if (a.bond - a.locked < lock) throw new Error("InsufficientFreeBond");
        a.locked += lock;
        v.orders.set(q.orderId, {
          agentId: q.agentId,
          buyer: q.buyer,
          asset: q.asset,
          amountUsdCents: q.amountUsdCents,
          deadline: q.deadline,
          lockedHsk: lock,
          state: 1,
          payloadHash: `0x${"0".repeat(64)}`,
          reportedPrice: 0n,
          reportedAt: 0n,
          paymentRef: `0x${"0".repeat(64)}`,
        });
        return v.tx([{ eventName: "OrderBound", args: { orderId: q.orderId, lockedHsk: lock } }]);
      },
      async attachPayment(orderId: Hex, ref: Hex) {
        const o = v.orders.get(orderId)!;
        if (o.buyer.toLowerCase() !== from.toLowerCase()) throw new Error("NotBuyer");
        o.paymentRef = ref;
        return v.tx([{ eventName: "PaymentAttached", args: { orderId, paymentRef: ref } }]);
      },
      async deliver(d: Delivery, sig: Hex) {
        const o = v.orders.get(d.orderId)!;
        if (o.state !== 1) throw new Error("BadState");
        if (v.time > o.deadline) throw new Error("Expired");
        if (d.reportedAt > v.time || v.time - d.reportedAt > 600n) throw new Error("StaleReport");
        const signer = await recoverAddress({ hash: hashDelivery(v.chainId, v.vault, d), signature: sig });
        if (signer.toLowerCase() !== v.agents.get(o.agentId)!.signer.toLowerCase()) throw new Error("BadSignature");
        Object.assign(o, { payloadHash: d.payloadHash, reportedPrice: d.reportedPrice, reportedAt: d.reportedAt, state: 2 });
        return v.tx([{ eventName: "Delivered", args: { ...d } }]);
      },
      async settle(orderId: Hex) {
        const o = v.orders.get(orderId)!;
        if (o.state !== 2) throw new Error("BadState");
        const a = v.agents.get(o.agentId)!;
        const p = v.prices.get(o.asset)!;
        const diff = o.reportedPrice > p ? o.reportedPrice - p : p - o.reportedPrice;
        const bps = (diff * 10000n) / p;
        a.locked -= o.lockedHsk;
        if (bps <= BigInt(a.maxDeviationBps)) {
          o.state = 3;
          a.passed++;
          return v.tx([{ eventName: "Passed", args: { orderId, oraclePrice: p, reportedPrice: o.reportedPrice, deviationBps: bps } }]);
        }
        o.state = 4;
        a.bond -= o.lockedHsk;
        a.slashed++;
        credit(o.buyer, o.lockedHsk);
        return v.tx([
          { eventName: "Slashed", args: { orderId, reason: 0, compensationHsk: o.lockedHsk, oraclePrice: p, reportedPrice: o.reportedPrice, deviationBps: bps } },
        ]);
      },
      async claimTimeout(orderId: Hex) {
        const o = v.orders.get(orderId)!;
        if (o.state !== 1) throw new Error("BadState");
        if (v.time <= o.deadline) throw new Error("NotExpired");
        const a = v.agents.get(o.agentId)!;
        a.locked -= o.lockedHsk;
        a.bond -= o.lockedHsk;
        a.slashed++;
        o.state = 4;
        credit(o.buyer, o.lockedHsk);
        return v.tx([{ eventName: "Slashed", args: { orderId, reason: 1, compensationHsk: o.lockedHsk, oraclePrice: 0n, reportedPrice: 0n, deviationBps: 0n } }]);
      },
      async flagInjection(orderId: Hex, evidence: Hex) {
        const o = v.orders.get(orderId)!;
        if (o.buyer.toLowerCase() !== from.toLowerCase()) throw new Error("NotBuyer");
        v.agents.get(o.agentId)!.strikes++;
        v.strikes.push(evidence);
        return v.tx([{ eventName: "Strike", args: { orderId, evidenceHash: evidence } }]);
      },
    };
  }

  chain(buyer: Address, seller: Address): BondPayChain {
    return { reader: this.reader(), buyer: this.writer(buyer), seller: this.writer(seller) };
  }
}
