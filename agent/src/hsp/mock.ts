import type { HspOrder, HspPayer, HspSigned, HspStatus, HspSubmitted, PayRequest } from "./types.ts";

/**
 * Mock HSP payer. Used ONLY while the HSP QA endpoint rejects our IP (HTTP 403 allowlist).
 * It never produces a transaction hash, signature or attribution result: ids are prefixed "sim-"
 * and every step shown to users says "simulated — HSP allowlist pending".
 */
export class MockHspPayer implements HspPayer {
  readonly mode = "mock" as const;
  constructor(readonly reason: string, private readonly delayMs = 400) {}

  private wait() {
    return new Promise((r) => setTimeout(r, this.delayMs));
  }

  async createOrder(req: PayRequest): Promise<HspOrder> {
    await this.wait();
    const id = crypto.randomUUID().slice(0, 8);
    return { mode: "mock", flowId: `sim-flow-${id}`, paymentRequestId: `sim-pr-${req.orderId.slice(2, 10)}-${id}` };
  }

  async sign(_order: HspOrder): Promise<HspSigned> {
    await this.wait();
    return { resigns: 0 };
  }

  async submit(_order: HspOrder, signed: HspSigned): Promise<HspSubmitted> {
    await this.wait();
    return { status: "simulated", resigns: signed.resigns };
  }

  async query(_order: HspOrder): Promise<HspStatus> {
    await this.wait();
    return { status: "simulated" };
  }
}
