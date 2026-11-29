import { useEffect, useRef, useState } from 'react'
import { api, bps, price8, short, type ApiError, type LedgerRow, type Run, type Scenario, type Status, type Step, type Verdict } from './api'

const SCENARIOS: { key: Scenario; emoji: string; title: string; blurb: string; tone: string }[] = [
  { key: 'honest', emoji: '✅', title: 'Honest', blurb: 'Seller signs the true reference price the vault will check.', tone: 'border-emerald-300 hover:bg-emerald-50' },
  { key: 'spoof', emoji: '🚨', title: 'Spoof +15%', blurb: 'Seller signs a price 15% above the oracle.', tone: 'border-red-300 hover:bg-red-50' },
  { key: 'ghost', emoji: '👻', title: 'Ghost', blurb: 'Seller takes the paid order and never delivers (~1 min).', tone: 'border-slate-300 hover:bg-slate-50' },
  { key: 'inject', emoji: '☠️', title: 'Injection', blurb: 'Honest price, but the rationale hides a prompt injection.', tone: 'border-amber-300 hover:bg-amber-50' },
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
        const row = rows.find((r) => r.scenario === s) ?? null
        setReplay(row)
        setNotice(
          err.body?.replay
            ? `${err.body?.detail ?? 'Live-run cap reached.'} Showing the most recent real ${s} run instead.`
            : `One live run per minute per visitor — try again in ${err.body?.retryAfterSec ?? 60}s. Meanwhile, here is the most recent real ${s} run.`,
        )
      } else setNotice(`Could not start the run: ${err.message}`)
    } finally {
      setStarting(null)
    }
  }

  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-ink">Pick what the seller agent does. No wallet needed.</h2>
        <p className="text-sm text-slate-600">
          TraderBot (buyer) buys a {status?.paymentUsd ? `$${status.paymentUsd}` : 'small'} BTC/USD signal from SignalDesk (seller, agent #{status?.agent.id ?? '…'}
          ). Every on-chain step below is a real transaction on {status?.chainId === 177 ? 'HSK Chain mainnet' : 'HSK Chain testnet'}.
        </p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {SCENARIOS.map((s) => (
          <button
            key={s.key}
            disabled={busy}
            onClick={() => start(s.key)}
            className={`group rounded-2xl border-2 bg-white p-4 sm:p-5 text-left shadow-sm transition disabled:cursor-not-allowed disabled:opacity-50 ${s.tone} ${
              run?.scenario === s.key ? 'ring-4 ring-ink/20' : ''
            }`}
          >
            <div className="text-3xl sm:text-4xl">{s.emoji}</div>
            <div className="mt-2 text-lg sm:text-xl font-extrabold text-ink">{s.title}</div>
            <div className="mt-1 text-xs sm:text-sm text-slate-600">{s.blurb}</div>
            {starting === s.key && <div className="mt-2 text-xs font-semibold text-ink">starting…</div>}
          </button>
        ))}
      </div>

      {notice && <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">{notice}</div>}

      {run && (
        <div className="grid gap-6 lg:grid-cols-5">
          <div className="lg:col-span-3">
            <Timeline run={run} />
          </div>
          <div className="lg:col-span-2">
            {run.status === 'done' && run.result ? (
              <VerdictCard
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
              <div className="rounded-2xl border-2 border-slate-300 bg-white p-6">
                <div className="text-2xl font-extrabold text-slate-700">Run failed</div>
                <p className="mt-2 text-sm text-slate-600 break-words">{run.error}</p>
              </div>
            ) : (
              <div className="rounded-2xl border-2 border-dashed border-slate-300 bg-white p-6 text-slate-500">
                <div className="text-lg font-semibold">Waiting for settlement…</div>
                <p className="mt-1 text-sm">The verdict comes from the BondVault contract's own event, not from this server.</p>
              </div>
            )}
          </div>
        </div>
      )}

      {replay && !run && (
        <div className="space-y-2">
          <div className="text-sm font-semibold text-slate-600">Replay of a recorded real run · {new Date(replay.createdAt).toLocaleString()}</div>
          <VerdictCard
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

const ICON: Record<Step['status'], string> = { pending: '○', running: '◐', done: '●', failed: '✕', skipped: '–' }
const ICON_CLS: Record<Step['status'], string> = {
  pending: 'text-slate-300 border-slate-200',
  running: 'text-sky-600 border-sky-300 animate-pulse',
  done: 'text-emerald-600 border-emerald-300',
  failed: 'text-red-600 border-red-300',
  skipped: 'text-slate-400 border-slate-200',
}

function Timeline({ run }: { run: Run }) {
  return (
    <ol className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div className="text-sm font-bold uppercase tracking-wide text-slate-500">Live steps · {run.scenario}</div>
        {run.orderId && <div className="font-mono text-xs text-slate-500">order {short(run.orderId, 8)}</div>}
      </div>
      {run.steps.map((s, i) => (
        <li key={s.key} className="relative flex gap-3 pb-4 last:pb-0">
          {i < run.steps.length - 1 && <span className="absolute left-[13px] top-7 h-[calc(100%-1.5rem)] w-px bg-slate-200" />}
          <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 bg-white text-sm font-bold ${ICON_CLS[s.status]}`}>
            {ICON[s.status]}
          </span>
          <div className="min-w-0 flex-1">
            <div className={`font-semibold ${s.status === 'pending' || s.status === 'skipped' ? 'text-slate-400' : 'text-slate-800'}`}>{s.label}</div>
            {s.detail && (
              <div
                className={`mt-0.5 text-sm break-words ${
                  s.detail.startsWith('simulated') ? 'text-amber-700' : s.status === 'failed' ? 'text-red-700' : 'text-slate-600'
                }`}
              >
                {s.detail}
              </div>
            )}
            {s.link && (
              <a href={s.link} target="_blank" rel="noreferrer" className="mt-0.5 inline-block font-mono text-xs text-sky-700 underline underline-offset-2">
                tx {short(s.txHash)} ↗
              </a>
            )}
          </div>
        </li>
      ))}
    </ol>
  )
}

const VERDICT_STYLE: Record<Verdict, { title: string; sub: string; cls: string }> = {
  PASS: { title: 'PASS', sub: 'Signed price matched the on-chain oracle. Bond lock released.', cls: 'border-pass bg-emerald-50 text-pass' },
  SLASHED_PRICE: { title: 'SLASHED', sub: 'The seller signed a lie. The vault paid the buyer from the bond.', cls: 'border-slash bg-red-50 text-slash' },
  SLASHED_TIMEOUT: { title: 'SLASHED', sub: 'The seller ghosted past its own signed deadline. The vault paid the buyer.', cls: 'border-slash bg-red-50 text-slash' },
  BLOCKED_INJECTION: {
    title: 'BLOCKED',
    sub: 'Prompt injection stopped by the buyer firewall. Strike recorded on-chain; no bond moved for it.',
    cls: 'border-block bg-amber-50 text-block',
  },
}

export function VerdictCard(p: {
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
  const v = VERDICT_STYLE[p.verdict]
  const slashed = p.verdict.startsWith('SLASHED')
  return (
    <div className={`rounded-2xl border-4 p-5 sm:p-6 shadow-sm ${v.cls}`}>
      <div className="text-5xl sm:text-6xl font-black tracking-tight">{v.title}</div>
      <div className="mt-1 text-sm sm:text-base font-semibold">{v.sub}</div>

      {slashed && p.compensationHsk && (
        <div className="mt-5">
          <div className="text-xs font-bold uppercase tracking-wide opacity-80">Paid to buyer from seller bond</div>
          <div className="text-4xl sm:text-5xl font-black tabular-nums">+{p.compensationHsk} HSK</div>
        </div>
      )}

      {(p.oraclePrice || p.reportedPrice) && (
        <dl className="mt-5 grid grid-cols-3 gap-2 text-slate-800">
          <Stat label="Seller signed" value={price8(p.reportedPrice)} />
          <Stat label="On-chain oracle" value={price8(p.oraclePrice)} />
          <Stat label="Deviation" value={`${bps(p.deviationBps)}`} hint={p.maxDeviationBps !== undefined ? `limit ${bps(p.maxDeviationBps)}` : undefined} />
        </dl>
      )}

      {p.firewallRules && p.firewallRules.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-1">
          {p.firewallRules.map((r) => (
            <span key={r} className="rounded bg-amber-200/70 px-2 py-0.5 font-mono text-xs text-amber-950">
              {r}
            </span>
          ))}
        </div>
      )}

      {p.summary && <p className="mt-4 text-sm text-slate-700">{p.summary}</p>}

      <div className="mt-5 space-y-1.5 text-sm text-slate-700">
        {p.settleLink && (
          <a href={p.settleLink} target="_blank" rel="noreferrer" className="block font-semibold text-sky-800 underline underline-offset-2">
            Settlement transaction on explorer ↗
          </a>
        )}
        <div>
          HSP payment:{' '}
          {p.hspMode === 'mock' ? (
            <span className="font-semibold text-amber-700">simulated — HSP allowlist pending</span>
          ) : (
            <>
              <span className="font-mono">{short(p.hspPaymentId, 10)}</span> · attribution_verified:{' '}
              <span className={`font-semibold ${p.attributionVerified ? 'text-pass' : 'text-slate-500'}`}>{String(p.attributionVerified ?? 'pending')}</span>
              {p.hspExplorer && (
                <>
                  {' '}
                  ·{' '}
                  <a href={p.hspExplorer} target="_blank" rel="noreferrer" className="text-sky-800 underline underline-offset-2">
                    HSP tx ↗
                  </a>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg bg-white/70 p-2">
      <dt className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="text-sm sm:text-base font-bold tabular-nums">{value}</dd>
      {hint && <dd className="text-[11px] text-slate-500">{hint}</dd>}
    </div>
  )
}
