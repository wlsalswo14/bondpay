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

  const chain = !status ? 'connecting…' : status.chainId === 177 ? 'HSK Chain mainnet' : status.chainId === 133 ? 'HSK Chain testnet' : `chain ${status.chainId}`

  return (
    <div className="mx-auto max-w-3xl px-5 sm:px-8">
      <header className="flex items-center justify-between border-b border-line py-5">
        <div className="text-lg font-bold tracking-tight">BondPay</div>
        <nav className="flex gap-6 text-[15px]" role="tablist">
          <TabLink active={tab === 'try'} onClick={() => go('try')}>
            Try it
          </TabLink>
          <TabLink active={tab === 'verify'} onClick={() => go('verify')}>
            Verify it
          </TabLink>
        </nav>
      </header>

      <section className="pt-14 pb-10">
        <h1 className="text-[34px] sm:text-[44px] font-bold leading-[1.15] tracking-tight">
          x402 lets agents pay.
          <br />
          BondPay makes them pay back.
        </h1>
        <p className="mt-5 max-w-2xl text-[18px] text-sub">
          Seller agents post an HSK bond. If a paid agent lies or never delivers, anyone can settle on-chain and the buyer is refunded from that bond.
        </p>
        <div className="mt-5 flex flex-wrap gap-x-5 gap-y-1 text-[14px] text-sub">
          <span>{chain}</span>
          {status && (
            <span title={status.hspReason}>
              HSP payment: {status.hspMode === 'live' ? <b className="text-pass">live</b> : <b className="text-block">simulated (allowlist pending)</b>}
            </span>
          )}
        </div>
      </section>

      <main className="space-y-16 pb-16">
        {statusErr && !status && <p className="text-block">Backend unreachable ({statusErr}). The demo API may be offline.</p>}
        {tab === 'try' ? <TryIt status={status} onSettled={refresh} /> : <VerifyIt status={status} />}
        <TrustBoundary status={status} />
      </main>

      <footer className="border-t border-line py-6 text-[13px] text-faint">
        HSK Chain Horizon Hackathon · Seoul — Track 2. Demo wallets belong to the BondPay team; slashed HSK is recycled into the seller bond between demos.
      </footer>
    </div>
  )
}

function TabLink({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`border-b-2 pb-1 transition ${active ? 'border-ink font-semibold text-ink' : 'border-transparent text-sub hover:text-ink'}`}
    >
      {children}
    </button>
  )
}
