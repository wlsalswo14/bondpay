import { useEffect, useState } from 'react'
import { api, bps, price8, short, type LedgerRow, type Status, type Verdict } from './api'

const VERDICT_PILL: Record<Verdict, string> = {
  PASS: 'bg-emerald-100 text-emerald-800',
  SLASHED_PRICE: 'bg-red-100 text-red-800',
  SLASHED_TIMEOUT: 'bg-red-100 text-red-800',
  BLOCKED_INJECTION: 'bg-amber-100 text-amber-900',
}

export function VerifyIt({ status }: { status: Status | null }) {
  const [rows, setRows] = useState<LedgerRow[] | null>(null)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    const load = () =>
      api
        .ledger()
        .then((r) => {
          setRows(r)
          setErr(null)
        })
        .catch((e: Error) => setErr(e.message))
    load()
    const t = setInterval(load, 20_000)
    return () => clearInterval(t)
  }, [])

  const ex = status?.explorer
  const txUrl = (h?: string) => (ex && h ? `${ex}/tx/${h}` : undefined)
  const addrUrl = (a?: string) => (ex && a ? `${ex}/address/${a}` : undefined)

  return (
    <section className="space-y-6">
      {status && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-bold text-ink">
              {status.agent.name ?? 'SignalDesk'} · agent #{status.agent.id}
            </h2>
            <div className="text-xs text-slate-500">
              tolerance {bps(status.agent.maxDeviationBps)} · SLA {status.agent.slaSeconds}s · merchant_name <span className="font-mono">{status.merchantName}</span>
            </div>
          </div>
          <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <Big label="Bond" value={`${status.agent.bondHsk} HSK`} />
            <Big label="Locked" value={`${status.agent.lockedHsk} HSK`} />
            <Big label="Free" value={`${status.agent.freeHsk} HSK`} />
            <Big label="Passed" value={String(status.agent.passed)} tone="text-pass" />
            <Big label="Slashed" value={String(status.agent.slashed)} tone="text-slash" />
            <Big label="Strikes" value={String(status.agent.strikes)} tone="text-block" />
          </div>
        </div>
      )}

      {status && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm">
            <h3 className="text-sm font-bold uppercase tracking-wide text-slate-500">Contracts &amp; agents</h3>
            <ul className="mt-3 space-y-2 text-sm">
              <Addr label="BondVault" addr={status.vault} href={addrUrl(status.vault)} />
              <Addr label="OracleGuard" addr={status.oracle.address ?? status.oracleAddress} href={addrUrl(status.oracle.address ?? status.oracleAddress)} />
              <Addr label="SignalDesk signer (seller)" addr={status.agent.signer} href={addrUrl(status.agent.signer)} />
              <Addr label="TraderBot (buyer)" addr={status.buyer.address} href={addrUrl(status.buyer.address)} />
            </ul>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm">
            <h3 className="text-sm font-bold uppercase tracking-wide text-slate-500">Oracle used for settlement</h3>
            <div className="mt-2 text-sm">
              <span className={`rounded px-2 py-0.5 text-xs font-semibold ${status.oracle.mock ? 'bg-amber-100 text-amber-900' : 'bg-emerald-100 text-emerald-900'}`}>
                {status.oracle.source ?? (status.oracle.mock ? 'testnet mock oracle' : 'on-chain oracle')}
              </span>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="text-xs text-slate-500">BTC/USD</dt>
                <dd className="text-lg font-bold tabular-nums">{price8(status.oracle.BTC_USD)}</dd>
                {status.oracle.apro?.BTC_USD && <dd className="text-xs text-slate-500">APRO cross-check {price8(status.oracle.apro.BTC_USD)}</dd>}
              </div>
              <div>
                <dt className="text-xs text-slate-500">HSK/USD</dt>
                <dd className="text-lg font-bold tabular-nums">{price8(status.oracle.HSK_USD)}</dd>
                {status.oracle.apro?.HSK_USD && <dd className="text-xs text-slate-500">APRO cross-check {price8(status.oracle.apro.HSK_USD)}</dd>}
              </div>
            </dl>
            {status.oracle.updatedAt && <div className="mt-2 text-xs text-slate-500">updated {new Date(status.oracle.updatedAt * 1000).toLocaleString()}</div>}
          </div>
        </div>
      )}

      <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-baseline justify-between gap-2 p-4 sm:p-5">
          <h3 className="text-lg font-bold text-ink">Evidence ledger</h3>
          <div className="text-xs text-slate-500">{rows ? `${rows.length} orders, newest first` : 'loading…'}</div>
        </div>
        {err && <div className="px-5 pb-4 text-sm text-red-700">{err}</div>}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[880px] text-left text-sm">
            <thead className="border-y border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2">When</th>
                <th className="px-4 py-2">Scenario</th>
                <th className="px-4 py-2">Verdict</th>
                <th className="px-4 py-2 text-right">Signed</th>
                <th className="px-4 py-2 text-right">Oracle</th>
                <th className="px-4 py-2 text-right">Dev.</th>
                <th className="px-4 py-2 text-right">Paid to buyer</th>
                <th className="px-4 py-2">HSP payment</th>
                <th className="px-4 py-2">On-chain txs</th>
              </tr>
            </thead>
            <tbody>
              {rows?.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-4 py-6 text-center text-slate-500">
                    No orders yet — run one in Try It.
                  </td>
                </tr>
              )}
              {rows?.map((r) => (
                <tr key={r.orderId} className="border-b border-slate-100 align-top">
                  <td className="px-4 py-2 whitespace-nowrap text-slate-600">{new Date(r.createdAt).toLocaleString()}</td>
                  <td className="px-4 py-2 capitalize">{r.scenario}</td>
                  <td className="px-4 py-2">
                    <span className={`rounded px-2 py-0.5 text-xs font-bold ${VERDICT_PILL[r.verdict]}`}>{r.verdict}</span>
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums">{price8(r.reportedPrice)}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{price8(r.oraclePrice)}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{bps(r.deviationBps)}</td>
                  <td className="px-4 py-2 text-right tabular-nums font-semibold">{r.compensationHsk ? `${r.compensationHsk} HSK` : '—'}</td>
                  <td className="px-4 py-2 text-xs">
                    {r.hspMode === 'mock' ? (
                      <span className="text-amber-700">simulated — HSP allowlist pending</span>
                    ) : (
                      <div className="space-y-0.5">
                        <div className="font-mono">{short(r.hspPaymentId, 10)}</div>
                        <div>
                          {r.hspStatus ?? '—'} · attribution_verified <b>{String(r.attributionVerified ?? '—')}</b>
                        </div>
                        {r.hspExplorer && (
                          <a href={r.hspExplorer} target="_blank" rel="noreferrer" className="text-sky-700 underline">
                            HSP tx ↗
                          </a>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-2 text-xs">
                    <div className="flex flex-wrap gap-x-2 gap-y-0.5">
                      <TxLink label="bind" href={txUrl(r.bindTx)} />
                      <TxLink label="attach" href={txUrl(r.attachTx)} />
                      <TxLink label="deliver" href={txUrl(r.deliverTx)} />
                      <TxLink label="strike" href={txUrl(r.strikeTx)} />
                      <TxLink label="settle" href={txUrl(r.settleTx)} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}

function Big({ label, value, tone = 'text-ink' }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-xl bg-slate-50 p-3">
      <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`text-xl sm:text-2xl font-extrabold tabular-nums ${tone}`}>{value}</div>
    </div>
  )
}

function Addr({ label, addr, href }: { label: string; addr?: string; href?: string }) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-2">
      <span className="text-slate-600">{label}</span>
      {href ? (
        <a href={href} target="_blank" rel="noreferrer" className="font-mono text-xs sm:text-sm text-sky-700 underline underline-offset-2 break-all">
          {addr}
        </a>
      ) : (
        <span className="font-mono text-xs">{addr ?? '—'}</span>
      )}
    </li>
  )
}

function TxLink({ label, href }: { label: string; href?: string }) {
  if (!href) return null
  return (
    <a href={href} target="_blank" rel="noreferrer" className="text-sky-700 underline underline-offset-2">
      {label} ↗
    </a>
  )
}
