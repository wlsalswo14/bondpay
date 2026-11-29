import { formatEther, keccak256, stringToBytes, type Address, type Hex } from "viem";
import type { BondPayChain, DecodedEvent, TxResult } from "../chain.ts";
import type { LedgerRow, Run, RunResult, Scenario, Step, StepKey, Store } from "../db.ts";
import { ACCEPT_STATUSES, FINAL_STATUSES, SIMULATED, type HspOrder, type HspPayer, type HspStatus } from "../hsp/types.ts";
import type { SignalDesk, SignedDelivery } from "../seller/signalDesk.ts";
import { formatPrice8 } from "../lib/prices.ts";
import { inspectSignal } from "./firewall.ts";
import { summarize } from "./summary.ts";

export const STEP_LABELS: Record<StepKey, string> = {
  quote: "SignalDesk signs a Quote (EIP-712)",
  bind: "bindOrder — seller bond locked on-chain",
  hsp_order: "HSP create_order (x402 v2 cart mandate)",
  hsp_sign: "Buyer signs HSP payment authorization (EIP-712)",
  hsp_submit: "HSP finalize + submit_payment",
  hsp_confirm: "HSP query_payment until on-chain",
  deliver: "SignalDesk commits signed delivery on-chain",
  firewall: "TraderBot firewall (schema + injection rules)",
  settle: "settle() against on-chain oracle",
};
export const STEP_ORDER: StepKey[] = ["quote", "bind", "hsp_order", "hsp_sign", "hsp_submit", "hsp_confirm", "deliver", "firewall", "settle"];

export type TraderBotDeps = {
  chain: BondPayChain;
  seller: SignalDesk;
  hsp: () => HspPayer;
  store: Store;
  agentId: bigint;
  payTo?: Address;
  amountUsdCents: number;
  asset: string;
  confirmBudgetMs: number;
  pollMs: number;
  liveExtraDeadlineSec: number;
  txLink: (hash?: string) => string | undefined;
  hspExplorer: (chainId?: number) => string | undefined;
  sleep?: (ms: number) => Promise<void>;
  log?: (m: string) => void;
};

export function fmtHsk(wei: bigint): string {
  const s = formatEther(wei);
  const [w, f = ""] = s.split(".");
  const frac = f.slice(0, 6).replace(/0+$/, "");
  return frac ? `${w}.${frac}` : w!;
}

function ev(events: DecodedEvent[], name: string): Record<string, any> | undefined {
  return events.find((e) => e.eventName === name)?.args as Record<string, any> | undefined;
}

export function newRun(runId: string, scenario: Scenario, hspMode: "live" | "mock"): Run {
  const now = Date.now();
  return {
    runId,
    scenario,
    status: "running",
    hspMode,
    steps: STEP_ORDER.map((key) => ({
      key,
      label: key === "settle" && scenario === "ghost" ? "claimTimeout() after the seller's deadline" : STEP_LABELS[key],
      status: "pending",
    })),
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * TraderBot — the buyer agent. Owns BUYER_PK. Runs one purchase end-to-end:
 * quote → bind → HSP pay → (seller delivers) → firewall → settle / claimTimeout.
 * Every money-moving decision is made by the BondVault contract, not by this code.
 */
export class TraderBot {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly log: (m: string) => void;
  constructor(private readonly d: TraderBotDeps) {
    this.sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.log = d.log ?? ((m) => console.log(`[traderbot] ${m}`));
  }

  async run(run: Run): Promise<Run> {
    const { chain, seller, store } = this.d;
    const hsp = this.d.hsp();
    run.hspMode = hsp.mode;
    const save = () => {
      run.updatedAt = Date.now();
      store.saveRun(run);
    };
    const step = (key: StepKey) => run.steps.find((s) => s.key === key)!;
    const set = (key: StepKey, patch: Partial<Step>) => {
      Object.assign(step(key), patch);
      save();
    };
    const tx = (key: StepKey, r: TxResult, detail?: string) => set(key, { status: "done", txHash: r.hash, link: this.d.txLink(r.hash), ...(detail ? { detail } : {}) });
    const sim = (s: string) => (hsp.mode === "mock" ? `${SIMULATED} · ${s}` : s);

    let current: StepKey = "quote";
    let bound = false;
    let delivered = false;
    let orderId: Hex | undefined;
    let deadline = 0n;
    const ledger: Partial<LedgerRow> = { scenario: run.scenario, hspMode: hsp.mode, createdAt: run.createdAt, runId: run.runId, chainId: chain.reader.chainId };
    save();

    try {
      // 1. quote --------------------------------------------------------------
      current = "quote";
      set("quote", { status: "running" });
      const agent = await chain.reader.getAgent(this.d.agentId);
      const extra = hsp.mode === "live" ? this.d.liveExtraDeadlineSec : 0;
      const { quote, signature } = await seller.quote({
        buyer: chain.buyer.address,
        asset: this.d.asset,
        amountUsdCents: BigInt(this.d.amountUsdCents),
        extraSeconds: extra,
      });
      orderId = quote.orderId;
      deadline = quote.deadline;
      run.orderId = orderId;
      ledger.orderId = orderId;
      set("quote", {
        status: "done",
        detail: `${this.d.asset} signal for $${(this.d.amountUsdCents / 100).toFixed(2)} · SLA ${agent.slaSeconds}s${extra ? ` + ${extra}s HSP window` : ""} · order ${orderId.slice(0, 10)}…`,
      });

      // 2. bind ---------------------------------------------------------------
      current = "bind";
      set("bind", { status: "running" });
      const bind = await chain.buyer.bindOrder(quote, signature);
      bound = true;
      const lockedHsk = (ev(bind.events, "OrderBound")?.lockedHsk as bigint | undefined) ?? 0n;
      ledger.bindTx = bind.hash;
      tx("bind", bind, `${fmtHsk(lockedHsk)} HSK of SignalDesk's bond locked (120% of the payment)`);

      // 3-6. HSP payment ------------------------------------------------------
      current = "hsp_order";
      set("hsp_order", { status: "running" });
      const payTo = this.d.payTo ?? agent.payTo;
      const order = await hsp.createOrder({
        amountUsdCents: this.d.amountUsdCents,
        payTo,
        orderId,
        label: `SignalDesk ${this.d.asset} signal · BondPay order ${orderId.slice(0, 10)}`,
      });
      ledger.hspPaymentId = order.paymentRequestId;
      set("hsp_order", {
        status: "done",
        detail: sim(`flow ${order.flowId} · payment_request ${order.paymentRequestId}${order.option ? ` · ${order.option.coin} on ${order.option.network}` : ""}`),
      });

      current = "hsp_sign";
      set("hsp_sign", { status: "running" });
      const signed = await hsp.sign(order);
      set("hsp_sign", {
        status: "done",
        detail: sim(signed.tokenTotalRaw ? `signed eip712 for token_total_raw ${signed.tokenTotalRaw} (raw units)` : "payment authorization"),
      });

      current = "hsp_submit";
      set("hsp_submit", { status: "running" });
      const submitted = await hsp.submit(order, signed);
      let submitDetail = sim(`status ${submitted.status}${submitted.resigns ? ` · re-signed ${submitted.resigns}× (quote expiry)` : ""}`);
      if (hsp.mode === "live") {
        // On-chain evidence of the real HSP payment id. Never done for simulated payments.
        try {
          const ref = keccak256(stringToBytes(order.paymentRequestId));
          const att = await chain.buyer.attachPayment(orderId, ref);
          ledger.attachTx = att.hash;
          tx("hsp_submit", att, `${submitDetail} · attachPayment(keccak256(payment_request_id))`);
        } catch (e) {
          set("hsp_submit", { status: "done", detail: `${submitDetail} · attachPayment failed: ${(e as Error).message.slice(0, 120)}` });
        }
      } else {
        submitDetail += " · attachPayment skipped (no real HSP payment id)";
        set("hsp_submit", { status: "done", detail: submitDetail });
      }

      current = "hsp_confirm";
      set("hsp_confirm", { status: "running", detail: hsp.mode === "live" ? "polling query_payment every 15s" : undefined });
      const st = await this.confirm(hsp, order, run, ledger, set);
      ledger.hspStatus = st.status;
      if (st.status === "payment-failed") {
        set("hsp_confirm", { status: "failed", detail: `payment-failed: ${st.statusReason ?? "no reason given"}` });
        throw new PaymentFailed(st.statusReason ?? "payment-failed");
      }

      // 7. deliver ------------------------------------------------------------
      current = "deliver";
      let sd: SignedDelivery | null = null;
      if (run.scenario === "ghost") {
        set("deliver", { status: "skipped", detail: "SignalDesk went silent (ghost mode) — no signed delivery" });
      } else {
        set("deliver", { status: "running" });
        sd = await seller.produce(orderId, this.d.asset, run.scenario);
        const dl = await seller.deliverOnChain(sd!);
        delivered = true;
        ledger.deliverTx = dl.hash;
        ledger.reportedPrice = sd!.delivery.reportedPrice.toString();
        tx("deliver", dl, `signed price ${formatPrice8(sd!.delivery.reportedPrice)} · payloadHash ${sd!.delivery.payloadHash.slice(0, 10)}…`);
      }

      // 8. firewall -----------------------------------------------------------
      current = "firewall";
      let fw: ReturnType<typeof inspectSignal> | undefined;
      if (!sd) {
        set("firewall", { status: "skipped", detail: "nothing delivered" });
      } else {
        set("firewall", { status: "running" });
        fw = inspectSignal(sd.body, { orderId, payloadHash: sd.delivery.payloadHash, reportedPrice: sd.delivery.reportedPrice, asset: this.d.asset });
        if (fw.ok) {
          set("firewall", { status: "done", detail: "clean — schema valid, 0 injection rules hit. (Price honesty is checked on-chain, not here.)" });
        } else {
          const rules = [...new Set(fw.violations.map((v) => v.rule))];
          set("firewall", { status: "running", detail: `BLOCKED: ${rules.join(", ")} — recording strike on-chain…` });
          const fl = await chain.buyer.flagInjection(orderId, fw.evidenceHash);
          ledger.strikeTx = fl.hash;
          set("firewall", {
            status: "failed",
            txHash: fl.hash,
            link: this.d.txLink(fl.hash),
            detail: `BLOCKED before any LLM saw it: ${rules.join(", ")} · flagInjection strike (no bond moved)`,
          });
        }
      }

      // 9. settle / claimTimeout ----------------------------------------------
      current = "settle";
      set("settle", { status: "running" });
      const balBefore = await chain.reader.balance(chain.buyer.address);
      let settleTx: TxResult;
      if (run.scenario === "ghost") {
        for (;;) {
          const now = await chain.reader.blockTime();
          if (now > deadline) break;
          set("settle", { status: "running", detail: `waiting for the seller's signed deadline (${Number(deadline - now) + 1}s left)…` });
          await this.sleep(Math.min(5000, Math.max(1000, Number(deadline - now) * 1000)));
        }
        settleTx = await chain.buyer.claimTimeout(orderId);
      } else {
        settleTx = await chain.buyer.settle(orderId);
      }
      const balAfter = await chain.reader.balance(chain.buyer.address);
      ledger.settleTx = settleTx.hash;

      const passed = ev(settleTx.events, "Passed");
      const slashed = ev(settleTx.events, "Slashed");
      const result: RunResult = { verdict: "PASS", buyerHskDelta: fmtHsk(balAfter - balBefore) };
      if (slashed) {
        const reason = Number(slashed.reason);
        result.verdict = reason === 1 ? "SLASHED_TIMEOUT" : "SLASHED_PRICE";
        result.onchainOutcome = "Slashed";
        result.compensationHsk = fmtHsk(slashed.compensationHsk as bigint);
        if (reason !== 1) {
          result.oraclePrice = String(slashed.oraclePrice);
          result.reportedPrice = String(slashed.reportedPrice);
          result.deviationBps = Number(slashed.deviationBps);
        }
      } else if (passed) {
        result.onchainOutcome = "Passed";
        result.oraclePrice = String(passed.oraclePrice);
        result.reportedPrice = String(passed.reportedPrice);
        result.deviationBps = Number(passed.deviationBps);
      }
      if (fw && !fw.ok) {
        result.verdict = "BLOCKED_INJECTION";
        result.firewall = { ok: false, rules: [...new Set(fw.violations.map((v) => v.rule))] };
      } else if (fw) {
        result.firewall = { ok: true, rules: [] };
      }
      const settleDetail = slashed
        ? `Slashed → ${result.compensationHsk} HSK paid from bond to buyer` +
          (result.deviationBps !== undefined ? ` (deviation ${(result.deviationBps / 100).toFixed(2)}% > ${(agent.maxDeviationBps / 100).toFixed(2)}%)` : " (no delivery before deadline)")
        : `Passed (deviation ${((result.deviationBps ?? 0) / 100).toFixed(2)}% ≤ ${(agent.maxDeviationBps / 100).toFixed(2)}%) → bond lock released`;
      tx("settle", settleTx, settleDetail);

      Object.assign(ledger, {
        verdict: result.verdict,
        oraclePrice: result.oraclePrice,
        reportedPrice: result.reportedPrice ?? ledger.reportedPrice,
        deviationBps: result.deviationBps,
        compensationHsk: result.compensationHsk,
      });
      result.hsp = {
        mode: hsp.mode,
        paymentId: order.paymentRequestId,
        status: ledger.hspStatus,
        attributionVerified: ledger.attributionVerified,
        txHash: ledger.hspTxHash,
        explorer: ledger.hspExplorer,
      };
      const s = await summarize({
        scenario: run.scenario,
        verdict: result.verdict,
        direction: fw?.sanitized?.direction,
        confidence: fw?.sanitized?.confidence,
        oraclePrice: result.oraclePrice,
        reportedPrice: result.reportedPrice,
        deviationBps: result.deviationBps,
        maxDeviationBps: agent.maxDeviationBps,
        compensationHsk: result.compensationHsk,
        firewallRules: result.firewall?.rules,
      });
      result.summary = s.text;
      result.summarySource = s.source;
      run.result = result;
      run.status = "done";
      store.upsertLedger(ledger as LedgerRow);
      save();
      return run;
    } catch (e) {
      const msg = (e as Error).message ?? String(e);
      this.log(`run ${run.runId} failed at ${current}: ${msg}`);
      if (step(current).status !== "failed") set(current, { status: "failed", detail: msg.slice(0, 300) });
      for (const s of run.steps) if (s.status === "pending") s.status = "skipped";
      run.status = "failed";
      run.error = msg.slice(0, 500);
      save();
      // Unpaid-order defence / lock release: the seller answers with a signed honest "UNPAID" delivery
      // and the order is settled (passes), so the bond is not left locked and claimTimeout cannot be abused.
      if (bound && !delivered && orderId) {
        try {
          const now = await chain.reader.blockTime();
          if (now < deadline) {
            const up = await seller.produceUnpaid(orderId, this.d.asset);
            await seller.deliverOnChain(up);
            const st = await chain.buyer.settle(orderId);
            run.error += ` · cleanup: seller delivered "UNPAID" and order settled (${st.hash})`;
            save();
          }
        } catch (c) {
          this.log(`cleanup failed: ${(c as Error).message}`);
        }
      }
      return run;
    }
  }

  /** Polls query_payment every pollMs until included/safe/finalized/failed or the budget ends; keeps following in the background. */
  private async confirm(
    hsp: HspPayer,
    order: HspOrder,
    run: Run,
    ledger: Partial<LedgerRow>,
    set: (k: StepKey, p: Partial<Step>) => void,
  ): Promise<HspStatus> {
    const apply = (st: HspStatus) => {
      if (st.attributionVerified !== undefined) ledger.attributionVerified = st.attributionVerified;
      if (st.txHash) {
        ledger.hspTxHash = st.txHash;
        const ex = this.d.hspExplorer(st.chainId ?? order.option?.chainId);
        if (ex) ledger.hspExplorer = `${ex}/tx/${st.txHash}`;
      }
      ledger.hspStatus = st.status;
    };
    if (hsp.mode === "mock") {
      const st = await hsp.query(order);
      set("hsp_confirm", { status: "done", detail: `${SIMULATED} · no on-chain HSP transaction` });
      return st;
    }
    const started = Date.now();
    let last: HspStatus = { status: "payment-submitted" };
    for (;;) {
      try {
        last = await hsp.query(order);
        apply(last);
      } catch (e) {
        set("hsp_confirm", { status: "running", detail: `query_payment error (will retry): ${(e as Error).message.slice(0, 160)}` });
      }
      const detail = `${last.status} · attribution_verified=${ledger.attributionVerified ?? "n/a"}${last.txHash ? ` · tx ${last.txHash.slice(0, 10)}…` : ""}`;
      if (ACCEPT_STATUSES.has(last.status) || last.status === "payment-failed") {
        set("hsp_confirm", { status: last.status === "payment-failed" ? "failed" : "done", detail, txHash: last.txHash, link: ledger.hspExplorer });
        if (!FINAL_STATUSES.has(last.status)) this.follow(hsp, order, run, ledger);
        return last;
      }
      if (Date.now() - started > this.d.confirmBudgetMs) {
        set("hsp_confirm", { status: "running", detail: `Pending confirmation (${last.status}) — still polling flow ${order.flowId}` });
        this.follow(hsp, order, run, ledger);
        return last;
      }
      set("hsp_confirm", { status: "running", detail });
      await this.sleep(this.d.pollMs);
    }
  }

  /** Background follower: keeps querying the same payment until safe/finalized/failed (max 30 min), updating run + ledger. */
  private follow(hsp: HspPayer, order: HspOrder, run: Run, ledger: Partial<LedgerRow>) {
    const { store } = this.d;
    void (async () => {
      const until = Date.now() + 30 * 60_000;
      while (Date.now() < until) {
        await this.sleep(this.d.pollMs);
        try {
          const st = await hsp.query(order);
          const patch: Partial<LedgerRow> = { hspStatus: st.status };
          if (st.attributionVerified !== undefined) patch.attributionVerified = st.attributionVerified;
          if (st.txHash) {
            patch.hspTxHash = st.txHash;
            const ex = this.d.hspExplorer(st.chainId ?? order.option?.chainId);
            if (ex) patch.hspExplorer = `${ex}/tx/${st.txHash}`;
          }
          Object.assign(ledger, patch);
          if (ledger.orderId) store.patchLedger(ledger.orderId, patch);
          const s = run.steps.find((x) => x.key === "hsp_confirm")!;
          s.detail = `${st.status} · attribution_verified=${ledger.attributionVerified ?? "n/a"}${st.txHash ? ` · tx ${st.txHash.slice(0, 10)}…` : ""}`;
          if (st.txHash) {
            s.txHash = st.txHash;
            s.link = ledger.hspExplorer;
          }
          if (ACCEPT_STATUSES.has(st.status)) s.status = "done";
          if (run.result?.hsp) Object.assign(run.result.hsp, { status: st.status, attributionVerified: ledger.attributionVerified, txHash: ledger.hspTxHash, explorer: ledger.hspExplorer });
          run.updatedAt = Date.now();
          store.saveRun(run);
          if (FINAL_STATUSES.has(st.status)) return;
        } catch {
          /* keep polling the same payment */
        }
      }
    })();
  }
}

class PaymentFailed extends Error {
  constructor(reason: string) {
    super(`HSP payment failed: ${reason}`);
  }
}
