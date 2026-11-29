/** Free public market data (CoinGecko simple price, no key). HSK id verified 2026-11-28: "hashkey-ecopoints". */
export const COINGECKO_IDS = { BTC_USD: "bitcoin", HSK_USD: "hashkey-ecopoints" } as const;

export type MarketQuote = { usd: number; change24h?: number; price8: bigint; source: string; fetchedAt: number };

let cache: { at: number; data: Record<keyof typeof COINGECKO_IDS, MarketQuote> } | undefined;

export function toPrice8(usd: number): bigint {
  // round to 8 decimals without float drift
  return BigInt(Math.round(usd * 1e8));
}

export function formatPrice8(p: bigint | string | number | undefined): string {
  if (p === undefined || p === null || p === "") return "-";
  const v = BigInt(p);
  const whole = v / 100000000n;
  const frac = (v % 100000000n).toString().padStart(8, "0").slice(0, 2);
  return `$${whole.toLocaleString("en-US")}.${frac}`;
}

export async function fetchMarket(maxAgeMs = 30_000): Promise<Record<keyof typeof COINGECKO_IDS, MarketQuote>> {
  if (cache && Date.now() - cache.at < maxAgeMs) return cache.data;
  const ids = Object.values(COINGECKO_IDS).join(",");
  const url = `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true`;
  const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`coingecko ${res.status}`);
  const j = (await res.json()) as Record<string, { usd?: number; usd_24h_change?: number }>;
  const out = {} as Record<keyof typeof COINGECKO_IDS, MarketQuote>;
  for (const [k, id] of Object.entries(COINGECKO_IDS) as [keyof typeof COINGECKO_IDS, string][]) {
    const row = j[id];
    if (!row?.usd || !(row.usd > 0)) throw new Error(`coingecko: no price for ${id}`);
    out[k] = { usd: row.usd, change24h: row.usd_24h_change, price8: toPrice8(row.usd), source: "coingecko", fetchedAt: Date.now() };
  }
  cache = { at: Date.now(), data: out };
  return out;
}
