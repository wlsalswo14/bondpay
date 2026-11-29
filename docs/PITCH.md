# Seoul Demo Day pitch (4 min + Q&A)

## 흐름
1. **0:00 – 버튼부터 누른다** → Try It에서 "Spoof +15%" 클릭
   - 말: "I just paid a lying AI agent. Let's watch HSK Chain take the money back."
   - 이유: HSP 확인에 15~30초 걸린다 → 그동안 설명한다
2. **0:20 – 문제 (슬라이드 1)**
   - "Agent payments are upfront. Every Track 2 guard protects the buyer's wallet. Nobody makes the seller accountable."
3. **0:50 – 해결 (슬라이드 2)**
   - bond → signed quote → HSP pay → signed delivery → permissionless settle
4. **1:30 – 결과 확인**
   - 빨간 SLASHED 카드 → Blockscout `Slashed` 이벤트 → 구매자 잔액 증가
5. **2:10 – 신뢰 경계 (슬라이드 3)**
   - 표 하나: 가격·시간 초과는 트러스트리스, 인젝션은 strike만
   - APRO 발견 한 줄: "APRO blocks contract reads on mainnet — we fell back to HSKSwap TWAP and reported it."
6. **2:50 – 원장 + 로드맵**
   - Verify It 스크롤 → bondpay-mcp, HSP 메인넷 결제로 한 체인 정산
7. **3:30 – QR**
   - "Scan and slash a lying agent yourself — no wallet needed."

## 슬라이드 3장 문구
1. **Paid agents can lie.** x402 / HSP payments are upfront & irreversible. Guards today cap the buyer. Nobody bonds the seller.
2. **BondPay: bonded seller agents.** Seller posts HSK bond → signs quote → buyer pays via HSP → seller signs delivery → anyone settles vs HSKSwap TWAP → lie or ghost = bond pays buyer.
3. **Trust boundary.** Price lie: trustless · Ghosting: trustless · Replay: trustless · Injection: strike only · LLM: no keys, no verdicts.

## 예상 질문 → 답
| Q | A |
|---|---|
| Why is payment on Sepolia and the bond on HSK mainnet? | Official Q30 allows HSP QA + mainnet contracts. When HSP mainnet (177 USDC EIP-3009) opens, it's a config change to one chain. |
| Who decides the verdict? | Only the seller's own signature and the on-chain oracle. Our server can't move money. |
| HSKSwap liquidity is thin — can the oracle be manipulated? | 30-min TWAP, 5% tolerance, disputes only within 30 min of the report. For production: APRO once allowlisted, multi-source median. |
| Honest seller, oracle lags? | Tolerance 5% vs feed deviation 2%; after the window it always passes. |
| What stops a buyer from not paying and claiming timeout? | The seller answers unpaid orders with a signed honest notice → no timeout slash. |
| Business model? | Small fee on passed orders; part of slashes to an insurance pool. Bond size = trust badge = HSK demand. |
| Difference from Nundina / escrow projects? | They delay payment. We keep x402 upfront and make the seller's bond the guarantee — no change to the payment rail. |

## 준비물
- 노트북 충전기, HDMI/USB-C 어댑터, 휴대폰 핫스팟
- 오프라인 백업 영상 (인터넷 끊기면 바로 재생)
- QR 이미지 (데모 URL)
