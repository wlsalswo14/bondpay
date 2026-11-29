// Types mirror bondpay/SPEC.md "Agent backend ⇄ Web API".
export type Scenario = 'honest' | 'spoof' | 'ghost' | 'inject'
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped'
export type Step = { key: string; label: string; status: StepStatus; detail?: string; txHash?: string; link?: string }
export type Verdict = 'PASS' | 'SLASHED_PRICE' | 'SLASHED_TIMEOUT' | 'BLOCKED_INJECTION'

export type RunResult = {
  verdict: Verdict
  compensationHsk?: string
  oraclePrice?: string
  reportedPrice?: string
  deviationBps?: number
  buyerHskDelta?: string
  onchainOutcome?: 'Passed' | 'Slashed'
  summary?: string
  summarySource?: 'gemini' | 'rules'
  firewall?: { ok: boolean; rules: string[] }
  hsp?: { mode: 'live' | 'mock'; paymentId?: string; status?: string; attributionVerified?: boolean; txHash?: string; explorer?: string }
}

export type Run = {
  runId: string
  scenario: Scenario
  orderId?: string
  status: 'running' | 'done' | 'failed'
  steps: Step[]
  result?: RunResult
  error?: string
  hspMode: 'live' | 'mock'
  createdAt: number
}

export type LedgerRow = {
  orderId: string
  scenario: Scenario
  verdict: Verdict
  hspMode: 'live' | 'mock'
  hspPaymentId?: string
  hspStatus?: string
  attributionVerified?: boolean
  hspTxHash?: string
  hspExplorer?: string
  oraclePrice?: string
  reportedPrice?: string
  deviationBps?: number
  compensationHsk?: string
  bindTx: string
  attachTx?: string
  deliverTx?: string
  settleTx: string
  strikeTx?: string
  chainId: number
  createdAt: number
}

export type Status = {
  chainId: number
  explorer: string
  vault: string
  oracleAddress?: string
  hspMode: 'live' | 'mock'
  hspReason?: string
  merchantName: string
  paymentUsd?: string
  spoofBps?: number
  agent: {
    id: string
    name?: string
    signer: string
    payTo: string
    bondHsk: string
    lockedHsk: string
    freeHsk: string
    passed: number
    slashed: number
    strikes: number
    maxDeviationBps: number
    slaSeconds: number
  }
  buyer: { name?: string; address: string; hskBalance?: string; usdcBalance?: string }
  oracle: { address?: string; BTC_USD?: string; HSK_USD?: string; updatedAt?: number; mock: boolean; source?: string; apro?: { BTC_USD?: string; HSK_USD?: string } }
  queued?: number
}

const BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '')

async function j<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(body?.error ?? `HTTP ${res.status}`), { status: res.status, body })
  return body as T
}

export const api = {
  status: () => j<Status>('/api/status'),
  ledger: () => j<LedgerRow[]>('/api/ledger'),
  run: (id: string) => j<Run>(`/api/run/${id}`),
  start: (scenario: Scenario) => j<{ runId: string }>('/api/run', { method: 'POST', body: JSON.stringify({ scenario }) }),
}

export type ApiError = Error & { status?: number; body?: { replay?: boolean; retryAfterSec?: number; detail?: string; error?: string } }

export function price8(p?: string | number | null): string {
  if (p === undefined || p === null || p === '') return '—'
  const v = BigInt(p)
  const whole = v / 100000000n
  const cents = ((v % 100000000n) / 1000000n).toString().padStart(2, '0')
  return `$${whole.toLocaleString('en-US')}.${cents}`
}

export function short(h?: string, n = 6): string {
  if (!h) return '—'
  return h.length > 2 * n + 2 ? `${h.slice(0, n + 2)}…${h.slice(-4)}` : h
}

export function bps(b?: number): string {
  return b === undefined || b === null ? '—' : `${(b / 100).toFixed(2)}%`
}
