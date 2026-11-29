import { hashTypedData, keccak256, stringToBytes, toHex, type Address, type Hex, type LocalAccount } from "viem";

/** EIP-712 types exactly as in SPEC.md / BondVault.sol. */
export const BONDPAY_TYPES = {
  Quote: [
    { name: "orderId", type: "bytes32" },
    { name: "agentId", type: "uint256" },
    { name: "buyer", type: "address" },
    { name: "asset", type: "bytes32" },
    { name: "amountUsdCents", type: "uint256" },
    { name: "deadline", type: "uint64" },
  ],
  Delivery: [
    { name: "orderId", type: "bytes32" },
    { name: "payloadHash", type: "bytes32" },
    { name: "reportedPrice", type: "uint256" },
    { name: "reportedAt", type: "uint64" },
  ],
} as const;

export type Quote = {
  orderId: Hex;
  agentId: bigint;
  buyer: Address;
  asset: Hex;
  amountUsdCents: bigint;
  deadline: bigint;
};

export type Delivery = {
  orderId: Hex;
  payloadHash: Hex;
  reportedPrice: bigint;
  reportedAt: bigint;
};

export function bondpayDomain(chainId: number, verifyingContract: Address) {
  return { name: "BondPay", version: "1", chainId, verifyingContract } as const;
}

export function assetKey(name: string): Hex {
  return keccak256(stringToBytes(name));
}

export function payloadHashOf(body: string): Hex {
  return keccak256(stringToBytes(body));
}

export function hashQuote(chainId: number, vault: Address, q: Quote): Hex {
  return hashTypedData({ domain: bondpayDomain(chainId, vault), types: BONDPAY_TYPES, primaryType: "Quote", message: q });
}

export function hashDelivery(chainId: number, vault: Address, d: Delivery): Hex {
  return hashTypedData({ domain: bondpayDomain(chainId, vault), types: BONDPAY_TYPES, primaryType: "Delivery", message: d });
}

export async function signQuote(account: LocalAccount, chainId: number, vault: Address, q: Quote): Promise<Hex> {
  return account.signTypedData({ domain: bondpayDomain(chainId, vault), types: BONDPAY_TYPES, primaryType: "Quote", message: q });
}

export async function signDelivery(account: LocalAccount, chainId: number, vault: Address, d: Delivery): Promise<Hex> {
  return account.signTypedData({ domain: bondpayDomain(chainId, vault), types: BONDPAY_TYPES, primaryType: "Delivery", message: d });
}

export function randomOrderId(): Hex {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}
