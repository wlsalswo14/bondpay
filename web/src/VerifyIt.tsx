import { useEffect, useState } from 'react'
import { api, bps, price8, short, type LedgerRow, type Status, type Verdict } from './api'

const VERDICT_TEXT: Record<Verdict, { label: string; color: string }> = {
  PASS: { label: 'Passed', color: 'text-pass' },
  SLASHED_PRICE: { label: 'Slashed · price', color: 'text-slash' },
  SLASHED_TIMEOUT: { label: 'Slashed · timeout', color: 'text-slash' },
  BLOCKED_INJECTION: { label: 'Blocked', color: 'text-block' },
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
  const oracleAddr = status?.oracle.address ?? status?.oracleAddress

  return (
    <section className="space-y-14">
      {status && (
        <div>
          <h2 className="text-[24px] font-bold tracking-tight">
            {status.agent.name ?? 'SignalDesk'} <span className="font-normal text-sub">· seller agent #{status.agent.id}</span>
          </h2>
          <dl className="mt-6 grid grid-cols-3 gap-y-6 border-t border-line pt-5">
            <Num label="Bond" value={`${trim(status.agent.bondHsk)} HSK`} />
            <Num label="Locked" value={`${trim(status.agent.lockedHsk)} HSK`} />
            <Num label="Tolerance" value={bps(status.agent.maxDeviationBps)} />
            <Num label="Passed" value={String(status.agent.passed)} color="text-pass" />
            <Num label="Slashed" value={String(status.agent.slashed)} color="text-slash" />
            <Num label="Strikes" value={String(status.agent.strikes)} color="text-block" />
          </dl>
        </div>
      )}

      <div>
        <div className="flex items-baseline justify-between">
          <h2 className="text-[24px] font-bold tracking-tight">Every order</h2>
          <span className="text-[14px] text-sub">{rows ? `${rows.length} orders` : 'loading…'}</span>
        </div>
        {status?.hspMode === 'mock' && <p className="mt-2 text-[14px] text-block">HSP payments are simulated until our IP is allowlisted. All bond actions are real on-chain transactions.</p>}
        {err && <p className="mt-2 text-slash">{err}</p>}
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[560px] text-left">
            <thead className="text-[13px] text-sub">
              <tr className="border-b border-line">
                <th className="py-2 pr-4 font-normal">Result</th>
                <th className="py-2 pr-4 text-right font-normal">Difference</th>
                <th className="py-2 pr-4 text-right font-normal">Refund</th>
                <th className="py-2 pr-4 font-normal">When</th>
                <th className="py-2 font-normal">Proof</th>
              </tr>
            </thead>
            <tbody className="text-[15px]">
              {rows?.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-6 text-sub">
                    No orders yet. Run one in Try it.
                  </td>
                </tr>
              )}
              {rows?.map((r) => {
                const v = VERDICT_TEXT[r.verdict]
                return (
                  <tr key={r.orderId} className="border-b border-line">
                    <td className={`py-3 pr-4 font-medium ${v.color}`}>{v.label}</td>
                    <td className="num py-3 pr-4 text-right">{bps(r.deviationBps)}</td>
                    <td className="num py-3 pr-4 text-right">{r.compensationHsk ? `${trim(r.compensationHsk)} HSK` : '—'}</td>
                    <td className="py-3 pr-4 whitespace-nowrap text-sub">{when(r.createdAt)}</td>
                    <td className="py-3 text-[14px]">
                      {txUrl(r.settleTx) ? (
                        <a href={txUrl(r.settleTx)} target="_blank" rel="noreferrer">
                          settle
                        </a>
                      ) : (
                        '—'
                      )}
                      {txUrl(r.bindTx) && (
                        <>
                          {' · '}
                          <a href={txUrl(r.bindTx)} target="_blank" rel="noreferrer">
                            bind
                          </a>
                        </>
                      )}
                      {r.hspExplorer && (
                        <>
                          {' · '}
                          <a href={r.hspExplorer} target="_blank" rel="noreferrer">
                            HSP
                          </a>
                        </>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>

      {status && (
        <div>
          <h2 className="text-[24px] font-bold tracking-tight">Contracts</h2>
          <dl className="mt-4 border-t border-line text-[15px]">
            <Addr label="BondVault" addr={status.vault} href={addrUrl(status.vault)} />
            <Addr label="OracleGuard" addr={oracleAddr} href={addrUrl(oracleAddr)} />
            <Addr label="Seller signer" addr={status.agent.signer} href={addrUrl(status.agent.signer)} />
            <Addr label="Buyer" addr={status.buyer.address} href={addrUrl(status.buyer.address)} />
            <div className="flex justify-between gap-4 border-b border-line py-3">
              <dt className="text-sub">Oracle price</dt>
              <dd className="text-right">
                BTC {price8(status.oracle.BTC_USD)}
                <span className="block text-[13px] text-faint">{status.oracle.mock ? 'testnet mock oracle' : 'HSKSwap 30-min TWAP'}</span>
              </dd>
            </div>
          </dl>
        </div>
      )}
    </section>
  )
}

function trim(hsk: string): string {
  const n = Number(hsk)
  return Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 4 }) : hsk
}

function when(ms: number): string {
  const d = new Date(ms)
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function Num({ label, value, color = 'text-ink' }: { label: string; value: string; color?: string }) {
  return (
    <div>
      <dt className="text-[13px] text-sub">{label}</dt>
      <dd className={`num text-[26px] font-semibold leading-tight ${color}`}>{value}</dd>
    </div>
  )
}

function Addr({ label, addr, href }: { label: string; addr?: string; href?: string }) {
  return (
    <div className="flex justify-between gap-4 border-b border-line py-3">
      <dt className="text-sub">{label}</dt>
      <dd className="font-mono text-[14px]">
        {href ? (
          <a href={href} target="_blank" rel="noreferrer" title={addr}>
            {short(addr, 6)}
          </a>
        ) : (
          short(addr, 6)
        )}
      </dd>
    </div>
  )
}
