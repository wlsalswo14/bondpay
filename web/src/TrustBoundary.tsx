import type { Status } from './api'

const ROWS: { what: string; who: string; trustless: boolean; note: string }[] = [
  { what: 'Price lie', who: "Seller's own EIP-712 signature + on-chain oracle", trustless: true, note: 'BondVault.settle() compares them' },
  { what: 'Ghosting (timeout)', who: 'No signed delivery mined before the signed deadline', trustless: true, note: 'anyone can call claimTimeout()' },
  { what: 'Double settlement', who: 'Order state machine in BondVault', trustless: true, note: 'Bound → Delivered → Passed | Slashed' },
  { what: 'Prompt injection', who: "Buyer's deterministic firewall", trustless: false, note: 'buyer-side judgment → strike only, never moves bond' },
  { what: 'AI (LLM)', who: 'Summarises outcomes only', trustless: false, note: 'cannot sign, pick amounts or decide verdicts' },
]

export function TrustBoundary({ status }: { status: Status | null }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm">
      <h3 className="text-sm font-bold uppercase tracking-wide text-slate-500">Trust boundary — what is proven, what is not</h3>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[560px] text-left text-sm">
          <thead className="text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="py-1.5 pr-3">Decision</th>
              <th className="py-1.5 pr-3">Proven by</th>
              <th className="py-1.5 pr-3">Trust needed?</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map((r) => (
              <tr key={r.what} className="border-t border-slate-100">
                <td className="py-2 pr-3 font-semibold text-slate-800">{r.what}</td>
                <td className="py-2 pr-3 text-slate-600">
                  {r.who}
                  <div className="text-xs text-slate-400">{r.note}</div>
                </td>
                <td className="py-2 pr-3">
                  {r.trustless ? (
                    <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-800">No — trustless</span>
                  ) : (
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-700">Buyer-side · no money moves</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="mt-3 space-y-1 text-xs text-slate-500">
        <li>
          Oracle:{' '}
          {status?.oracle.mock
            ? 'testnet mock oracle (BTC/USD fed from a public price API by our keeper; testnet HSK valued at $1). Mainnet uses the HSKSwap V3 30-minute TWAP.'
            : 'HSKSwap V3 30-minute TWAP read on-chain by OracleGuard (APRO shown only as an off-chain cross-check).'}
        </li>
        <li>
          Payments run through HSP Agentic Payment (x402 v2 cart mandate) with merchant_name <span className="font-mono">{status?.merchantName ?? 'BondPay'}</span>.
          {status?.hspMode === 'mock' && ' Until our IP is allowlisted, HSP steps are clearly marked as simulated and no HSP transaction is shown.'}
        </li>
      </ul>
    </section>
  )
}
