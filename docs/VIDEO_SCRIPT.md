# 3-minute demo video — script (English narration + English subtitles)

녹화 방법 (무료)
- 녹화 → Windows `Win + Alt + R` (Xbox Game Bar) 또는 OBS Studio (무료)
- 목소리 → 직접 읽기. 부담되면 대본을 자막으로만 넣고 배경음 없이 진행해도 된다
- 편집 → Clipchamp (Windows 기본, 무료). HSP 대기 구간은 3배속 + "3x" 라벨
- 업로드 → YouTube "일부 공개(Unlisted)" → 로그아웃 창에서 재생 확인

| Time | Screen | Narration |
|---|---|---|
| 0:00–0:15 | Title card: **BondPay** — "x402 lets agents pay. BondPay makes them pay back." | "AI agents now pay each other with x402 and HSP. But those payments are upfront and irreversible." |
| 0:15–0:35 | Simple diagram: TraderBot pays SignalDesk $0.05 → gets a fake price → loses money | "If a paid signal agent returns a manipulated price — or nothing at all — the buyer has no recourse. Every guard today protects the buyer's spending. Nobody makes the seller accountable." |
| 0:35–0:55 | Architecture: bond → signed quote → HSP pay → signed delivery → settle | "With BondPay, seller agents post an HSK bond on HSK Chain. Every order locks 120% of the price. The seller signs both the quote and the delivery. Anyone can settle against the on-chain oracle." |
| 0:55–1:25 | **Try It → Honest**. Timeline lights up; HSP steps; `attribution_verified: true`; PASS (green) | "Honest seller. The buyer pays through the HSP Agentic Payment MCP, merchant name BondPay. The seller delivers a signed price, the contract checks it against the HSKSwap TWAP — within 5% — pass. Bond unlocked, reputation plus one." |
| 1:25–2:05 | **Try It → Spoof +15%**. Big red SLASHED card. Click Blockscout link → `Slashed` event, buyer balance increases | "Now the seller lies: plus fifteen percent. Its own signature is the evidence. Settlement is permissionless — the vault slashes the bond and pays the buyer in the same transaction. Here it is on the explorer." |
| 2:05–2:25 | **Ghost** → after deadline `claimTimeout` → SLASHED. **Injection** → firewall blocks, strike recorded | "A seller that takes the money and disappears gets slashed after its own signed deadline. A prompt-injection payload is blocked before any LLM sees it — recorded as a strike, because subjective calls never move money." |
| 2:25–2:45 | Trust-boundary table + Verify It ledger scroll | "What is trustless and what is not is written down. Every order is on the public ledger with HSP payment ids and explorer links." |
| 2:45–3:00 | End card: demo URL (QR), GitHub, contract addresses, "Seoul Demo Day — in person" | "BondPay. Bonded agents for HSK Chain. Try it — no wallet needed." |

체크
- [ ] 3:00 이하
- [ ] SLASHED 화면과 Blockscout `Slashed` 이벤트가 또렷이 보인다
- [ ] HSP가 아직 시뮬레이션이면 화면의 "simulated" 표시를 가리지 않는다 (정직이 점수다)
