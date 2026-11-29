import { useEffect, useRef, useState } from 'react'
import { api, bps, price8, short, type ApiError, type LedgerRow, type Run, type Scenario, type Status, type Step, type Verdict } from './api'

const SCENARIOS: { key: Scenario; title: string; blurb: string }[] = [
  { key: 'honest', title: 'Honest', blurb: 'Signs the real price.' },
  { key: 'spoof', title: 'Lies +15%', blurb: 'Signs a price 15% too high.' },
  { key: 'ghost', title: 'Ghosts', blurb: 'Takes the order, never delivers.' },
  { key: 'inject', title: 'Injects', blurb: 'Hides a prompt injection.' },
]

export function TryIt({ status, onSettled }: { status: Status | null; onSettled: () => void }) {
  const [run, setRun] = useState<Run | null>(null)
  const [replay, setReplay] = useState<LedgerRow | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [starting, setStarting] = useState<Scenario | null>(null)
  const timer = useRef<number | undefined>(undefined)

  const busy = !!starting || run?.status === 'running'

  useEffect(() => () => window.clearTimeout(timer.current), [])

  const poll = (id: string) => {
    api
      .run(id)
      .then((r) => {
        setRun(r)
        if (r.status === 'running') timer.current = window.setTimeout(() => poll(id), 1500)
        else onSettled()
      })
      .catch(() => (timer.current = window.setTimeout(() => poll(id), 3000)))
  }

  const start = async (s: Scenario) => {
    window.clearTimeout(timer.current)
    setNotice(null)
    setReplay(null)
    setStarting(s)
    try {
      const { runId } = await api.start(s)
      setRun(null)
      poll(runId)
    } catch (e) {
      const err = e as ApiError
      setRun(null)
      if (err.status === 429) {
        const rows = await api.ledger().catch(() => [] as LedgerRow[])
        setReplay(rows.find((r) => r.scenario === s) ?? null)
        setNotice(
          err.body?.replay
            ? `${err.body?.detail ?? 'Daily live-run limit reached.'} Showing the latest real run instead.`
            : `One live run per minute. Try again in ${err.body?.retryAfterSec ?? 60}s. Showing the latest real run.`,
        )
      } else setNotice(`Could not start: ${err.message}`)
    } finally {
      setStarting(null)
    }
  }

  return (
    <section>
      <h2 className="text-[24px] font-bold tracking-tight">What should the seller do?</h2>
      <p className="mt-2 text-sub">
        A buyer agent pays {status?.paymentUsd ? `$${status.paymentUsd}` : 'a few cents'} for a BTC price signal. Pick the seller's behaviour. No wallet needed.
      </p>

      <div className="mt-6 grid grid-cols-2 gap-3">
        {SCENARIOS.map((s) => {
          const selected = run?.scenario === s.key || starting === s.key
          return (
            <button
              key={s.key}
              disabled={busy}
              onClick={() => start(s.key)}
              className={`rounded-lg border px-5 py-4 text-left transition disabled:cursor-not-allowed ${
                selected ? 'border-ink' : 'border-line hover:border-ink'
              } ${busy && !selected ? 'opacity-40' : ''}`}
            >
              <div className="text-[18px] font-semibold">{s.title}</div>
              <div className="text-[15px] text-sub">{starting === s.key ? 'Starting…' : s.blurb}</div>
            </button>
          )
        })}
      </div>

      {notice && <p className="mt-5 text-[15px] text-block">{notice}</p>}

      {run && (
        <div className="mt-10 space-y-10">
          {run.status === 'done' && run.result ? (
            <VerdictView
              verdict={run.result.verdict}
              compensationHsk={run.result.compensationHsk}
              oraclePrice={run.result.oraclePrice}
              reportedPrice={run.result.reportedPrice}
              deviationBps={run.result.deviationBps}
              maxDeviationBps={status?.agent.maxDeviationBps}
              summary={run.result.summary}
              settleLink={run.steps.find((s) => s.key === 'settle')?.link}
              hspMode={run.hspMode}
              hspPaymentId={run.result.hsp?.paymentId}
              attributionVerified={run.result.hsp?.attributionVerified}
              hspExplorer={run.result.hsp?.explorer}
              firewallRules={run.result.firewall?.rules}
            />
          ) : run.status === 'failed' ? (
            <div>
              <div className="text-[28px] font-bold">Run failed</div>
              <p className="mt-1 break-words text-sub">{run.error}</p>
            </div>
          ) : (
            <p className="text-sub">Running on-chain… the verdict comes from the contract, not from this server.</p>
          )}
          <Timeline run={run} />
        </div>
      )}

      {replay && !run && (
        <div className="mt-10">
          <p className="mb-4 text-[14px] text-sub">Latest real run · {new Date(replay.createdAt).toLocaleString()}</p>
          <VerdictView
            verdict={replay.verdict}
            compensationHsk={replay.compensationHsk}
            oraclePrice={replay.oraclePrice}
            reportedPrice={replay.reportedPrice}
            deviationBps={replay.deviationBps}
            maxDeviationBps={status?.agent.maxDeviationBps}
            settleLink={status?.explorer ? `${status.explorer}/tx/${replay.settleTx}` : undefined}
            hspMode={replay.hspMode}
            hspPaymentId={replay.hspPaymentId}
            attributionVerified={replay.attributionVerified}
            hspExplorer={replay.hspExplorer}
          />
        </div>
      )}
    </section>
  )
}

const DOT: Record<Step['status'], string> = {
  pending: 'bg-line',
  running: 'bg-ink animate-pulse',
  done: 'bg-ink',
  failed: 'bg-slash',
  skipped: 'bg-line',
}

function Timeline({ run }: { run: Run }) {
  return (
    <div>
      <div className="mb-3 flex items-baseline justify-between text-[14px] text-sub">
        <span>Steps</span>
        {run.orderId && <span className="font-mono">order {short(run.orderId, 6)}</span>}
      </div>
      <ol className="border-t border-line">
        {run.steps.map((s) => {
          const muted = s.status === 'pending' || s.status === 'skipped'
          return (
            <li key={s.key} className="flex gap-4 border-b border-line py-3">
              <span className={`mt-[9px] h-2 w-2 shrink-0 rounded-full ${DOT[s.status]}`} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                  <span className={muted ? 'text-faint' : 'font-medium'}>{s.label}</span>
                  {s.link && (
                    <a href={s.link} target="_blank" rel="noreferrer" className="font-mono text-[13px]">
                      {short(s.txHash)}
                    </a>
                  )}
                </div>
                {s.detail && !muted && (
                  <div className={`text-[14px] break-words ${s.status === 'failed' ? 'text-slash' : s.detail.startsWith('simulated') ? 'text-block' : 'text-sub'}`}>
                    {s.detail}
                  </div>
                )}
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

const VERDICT: Record<Verdict, { title: string; sub: string; color: string }> = {
  PASS: { title: 'Passed', sub: 'The signed price matched the on-chain oracle. The bond was released.', color: 'text-pass' },
  SLASHED_PRICE: { title: 'Slashed', sub: 'The seller signed a false price. The buyer was refunded from the bond.', color: 'text-slash' },
  SLASHED_TIMEOUT: { title: 'Slashed', sub: 'The seller missed its own signed deadline. The buyer was refunded from the bond.', color: 'text-slash' },
  BLOCKED_INJECTION: { title: 'Blocked', sub: 'The buyer firewall stopped a prompt injection. A strike was recorded on-chain.', color: 'text-block' },
}

export function VerdictView(p: {
  verdict: Verdict
  compensationHsk?: string
  oraclePrice?: string
  reportedPrice?: string
  deviationBps?: number
  maxDeviationBps?: number
  summary?: string
  settleLink?: string
  hspMode: 'live' | 'mock'
  hspPaymentId?: string
  attributionVerified?: boolean
  hspExplorer?: string
  firewallRules?: string[]
}) {
  const v = VERDICT[p.verdict]
  const slashed = p.verdict.startsWith('SLASHED')
  return (
    <div>
      <div className={`text-[56px] sm:text-[72px] font-bold leading-none tracking-tight ${v.color}`}>{v.title}</div>
      <p className="mt-3 text-[18px]">{v.sub}</p>

      {slashed && p.compensationHsk && (
        <p className="mt-6 text-[15px] text-sub">
          Refunded to buyer
          <span className="block text-[36px] font-bold leading-tight text-ink">+{p.compensationHsk} HSK</span>
        </p>
      )}

      {(p.oraclePrice || p.reportedPrice) && (
        <dl className="mt-6 grid grid-cols-3 border-t border-line pt-4">
          <Num label="Seller signed" value={price8(p.reportedPrice)} />
          <Num label="On-chain price" value={price8(p.oraclePrice)} />
          <Num label="Difference" value={bps(p.deviationBps)} hint={p.maxDeviationBps !== undefined ? `limit ${bps(p.maxDeviationBps)}` : undefined} />
        </dl>
      )}

      {p.firewallRules && p.firewallRules.length > 0 && (
        <p className="mt-4 text-[14px] text-sub">
          Firewall rules hit: <span className="font-mono text-ink">{p.firewallRules.join(', ')}</span>
        </p>
      )}

      <div className="mt-5 flex flex-wrap gap-x-6 gap-y-1 text-[15px]">
        {p.settleLink && (
          <a href={p.settleLink} target="_blank" rel="noreferrer">
            View settlement on explorer →
          </a>
        )}
        {p.hspMode === 'mock' ? (
          <span className="text-block">HSP payment simulated (allowlist pending)</span>
        ) : (
          <span className="text-sub">
            HSP {short(p.hspPaymentId, 8)} · attribution {p.attributionVerified ? <b className="text-pass">verified</b> : 'pending'}
            {p.hspExplorer && (
              <>
                {' · '}
                <a href={p.hspExplorer} target="_blank" rel="noreferrer">
                  HSP tx →
                </a>
              </>
            )}
          </span>
        )}
      </div>
    </div>
  )
}

function Num({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div>
      <dt className="text-[13px] text-sub">{label}</dt>
      <dd className="num text-[20px] font-semibold">{value}</dd>
      {hint && <dd className="text-[13px] text-faint">{hint}</dd>}
    </div>
  )
}
