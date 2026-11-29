import { useCallback, useEffect, useState } from 'react'
import { api, type Status } from './api'
import { TryIt } from './TryIt'
import { VerifyIt } from './VerifyIt'
import { TrustBoundary } from './TrustBoundary'

type Tab = 'try' | 'verify'

function initialTab(): Tab {
  return location.hash === '#verify' ? 'verify' : 'try'
}

export default function App() {
  const [tab, setTab] = useState<Tab>(initialTab)
  const [status, setStatus] = useState<Status | null>(null)
  const [statusErr, setStatusErr] = useState<string | null>(null)

  const refresh = useCallback(() => {
    api
      .status()
      .then((s) => {
        setStatus(s)
        setStatusErr(null)
      })
      .catch((e: Error) => setStatusErr(e.message))
  }, [])

  useEffect(() => {
    refresh()
    const t = setInterval(refresh, 15_000)
    return () => clearInterval(t)
  }, [refresh])

  useEffect(() => {
    const onHash = () => setTab(initialTab())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const go = (t: Tab) => {
    setTab(t)
    history.replaceState(null, '', t === 'verify' ? '#verify' : '#try')
  }

  return (
    <div className="min-h-screen">
      <header className="bg-ink text-white">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 pt-6 pb-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <img src="/favicon.svg" alt="" className="h-9 w-9" />
              <div>
                <div className="text-xl font-extrabold tracking-tight">BondPay</div>
                <div className="text-xs text-slate-300">Bonded seller agents · HSP / x402 · HSK Chain</div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <ChainBadge status={status} />
              <HspBadge status={status} />
            </div>
          </div>
          <h1 className="mt-5 text-2xl sm:text-4xl font-extrabold leading-tight tracking-tight">
            x402 lets agents pay. <span className="text-emerald-300">BondPay makes them pay back.</span>
          </h1>
          <p className="mt-2 max-w-3xl text-sm sm:text-base text-slate-300">
            A seller agent posts an HSK bond. A buyer agent pays upfront through HSP. If the seller's own signed price contradicts the on-chain oracle, or it
            never delivers before its signed deadline, anyone can settle and the vault pays the buyer from the bond. No trusted verifier moves money.
          </p>
          <nav className="mt-5 flex gap-1" role="tablist">
            <TabButton active={tab === 'try'} onClick={() => go('try')}>
              Try It
            </TabButton>
            <TabButton active={tab === 'verify'} onClick={() => go('verify')}>
              Verify It
            </TabButton>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 sm:px-6 py-6 space-y-6">
        {statusErr && !status && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">Backend unreachable ({statusErr}). The demo API may be offline.</div>
        )}
        {tab === 'try' ? <TryIt status={status} onSettled={refresh} /> : <VerifyIt status={status} />}
        <TrustBoundary status={status} />
      </main>

      <footer className="mx-auto max-w-6xl px-4 sm:px-6 pb-10 text-xs text-slate-500">
        HSK Chain Horizon Hackathon · Seoul — Track 2 (Agent Payments &amp; A2A Settlement). Demo wallets are owned by the BondPay team; slashed HSK is recycled back
        into the seller bond between demos.
      </footer>
    </div>
  )
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`rounded-t-lg px-5 py-2.5 text-sm sm:text-base font-semibold transition ${
        active ? 'bg-[#f5f7fa] text-ink' : 'bg-white/10 text-white hover:bg-white/20'
      }`}
    >
      {children}
    </button>
  )
}

function HspBadge({ status }: { status: Status | null }) {
  if (!status) return null
  const live = status.hspMode === 'live'
  return (
    <span
      title={status.hspReason}
      className={`rounded-full px-3 py-1 font-semibold ${live ? 'bg-emerald-400 text-emerald-950' : 'bg-amber-300 text-amber-950'}`}
    >
      HSP: {live ? 'LIVE' : 'SIMULATED — allowlist pending'}
    </span>
  )
}

function ChainBadge({ status }: { status: Status | null }) {
  if (!status) return <span className="rounded-full bg-white/10 px-3 py-1">connecting…</span>
  const name = status.chainId === 177 ? 'HSK Chain mainnet' : status.chainId === 133 ? 'HSK Chain testnet' : `chain ${status.chainId}`
  return (
    <span className="rounded-full bg-white/10 px-3 py-1">
      {name} · {status.chainId}
    </span>
  )
}
