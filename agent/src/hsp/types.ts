export type HspMode = "live" | "mock";

export const SIMULATED = "simulated — HSP allowlist pending";

export type PayRequest = {
  amountUsdCents: number;
  payTo: `0x${string}`;
  orderId: `0x${string}`; // BondPay order id, used for cart ids / labels only
  label: string;
};

export type ChainOption = {
  network: string;
  chainId: number;
  coin: string;
  address: `0x${string}`;
  decimals: number;
  protocol: "eip3009" | "permit2" | string;
};

export type HspOrder = {
  mode: HspMode;
  flowId: string;
  paymentRequestId: string;
  paymentUrl?: string;
  option?: ChainOption;
  cartId?: string;
  raw?: unknown;
};

export type HspSigned = {
  tokenTotalRaw?: string;
  quoteExpiresAt?: string;
  payer?: string;
  prepared?: Record<string, unknown>;
  signature?: `0x${string}`;
  mandate?: unknown; // payment_mandate_json from finalize_payment
  resigns: number;
};

export type HspSubmitted = { status: string; raw?: unknown; resigns: number };

export type HspStatus = {
  status: string; // payment-submitted | ... | payment-finalized | payment-failed | simulated
  txHash?: string;
  attributionVerified?: boolean;
  network?: string;
  chainId?: number;
  statusReason?: string;
  raw?: unknown;
};

export interface HspPayer {
  readonly mode: HspMode;
  createOrder(req: PayRequest): Promise<HspOrder>;
  /** prepare_payment → balance check → EIP-712 sign → finalize_payment */
  sign(order: HspOrder): Promise<HspSigned>;
  /** submit_payment; re-signs on quote expiry / 30043 */
  submit(order: HspOrder, signed: HspSigned): Promise<HspSubmitted>;
  /** One query_payment call. */
  query(order: HspOrder): Promise<HspStatus>;
}

export const ACCEPT_STATUSES = new Set(["payment-included", "payment-safe", "payment-finalized"]);
export const FINAL_STATUSES = new Set(["payment-safe", "payment-finalized", "payment-failed"]);
