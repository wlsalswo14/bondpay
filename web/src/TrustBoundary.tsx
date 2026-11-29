import type { Status } from './api'

const ROWS: { what: string; how: string; trustless: boolean }[] = [
  { what: 'Seller lies about the price', how: "Its own signature is compared with the on-chain oracle.", trustless: true },
  { what: 'Seller never delivers', how: 'No signed delivery before its own deadline. Anyone can claim.', trustless: true },
  { what: 'Order settled twice', how: 'Blocked by the contract’s order state.', trustless: true },
  { what: 'Prompt injection', how: 'Buyer firewall blocks it. Strike only — no money moves.', trustless: false },
  { what: 'AI model', how: 'Writes summaries. Cannot sign, set amounts or decide.', trustless: false },
]

export function TrustBoundary({ status }: { status: Status | null }) {
  return (
    <section>
      <h2 className="text-[24px] font-bold tracking-tight">Who decides?</h2>
      <p className="mt-2 text-sub">Money only moves on facts the contract can check by itself.</p>
      <dl className="mt-6 border-t border-line">
        {ROWS.map((r) => (
          <div key={r.what} className="grid gap-1 border-b border-line py-4 sm:grid-cols-[1fr_1.4fr_auto] sm:gap-6">
            <dt className="font-medium">{r.what}</dt>
            <dd className="text-sub">{r.how}</dd>
            <dd className={`text-[14px] font-medium ${r.trustless ? 'text-pass' : 'text-sub'}`}>{r.trustless ? 'Trustless' : 'Buyer side'}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-[14px] text-faint">
        {status?.oracle.mock
          ? 'Testnet uses a mock oracle (BTC from a public API, testnet HSK valued at $1). Mainnet uses the HSKSwap 30-minute TWAP.'
          : 'Oracle: HSKSwap V3 30-minute TWAP, read on-chain.'}{' '}
        Payments go through HSP with merchant_name <span className="font-mono">{status?.merchantName ?? 'BondPay'}</span>.
      </p>
    </section>
  )
}
