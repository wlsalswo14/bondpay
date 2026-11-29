# 운영진에게 보낼 메시지 (복사해서 붙여 넣기)

보낼 곳
- 서울 텔레그램 그룹: https://t.me/+o8jNDBE_cf44NWFl
- 기술 담당 Frances: Telegram @w3frances (개인 메시지)
- 문서·API 담당: Telegram @ohalex
- 메일: dingyunpeng@hashkey.com

보내는 순서 → ① IP 등록 (가장 급함) → ② 메인넷 가스 → ③ APRO 허용목록

---

## ① HSP MCP IP 등록 요청 (지금 바로)

```
Hi Frances! I'm building "BondPay" for HSK Chain Horizon Seoul — Track 2 (Agent Payments & A2A Settlement).
Could you please add our egress IP to the HSP Agentic Payment MCP (QA) allowlist?

- Project: BondPay (merchant_name: BondPay)
- Egress IP: 210.216.215.168
- Endpoint: https://mcp-qa.hashkeymerchant.com/ (currently Cloudflare 403)

Our contracts are already live and verified on HSK testnet, and we're moving to mainnet (177) next.
Thank you!
```

※ 보내기 직전에 IP를 다시 확인한다 → PowerShell에서 `curl.exe ifconfig.me`
※ 공유기를 재부팅하면 IP가 바뀔 수 있다 → 바뀌면 새 IP로 다시 요청

---

## ② 메인넷 가스(HSK) 지원 요청

```
Hi team! BondPay (Track 2) needs a small amount of mainnet HSK to deploy on HSK Chain mainnet (177),
which is required for demo selection. Our deployment + ~20 demo orders need about 15 HSK.
Is there gas support for Seoul builders? Deployer address: 0xd752488D6324C4887CcC0Db426A13D1bD2B6fca3
Contracts are verified on testnet already. Thanks a lot!
```

지원이 없다는 답이 오면 → 텔레그램 참가자에게 같은 문구로 "15 HSK 빌려줄 분" 부탁

---

## ③ APRO 컨트랙트 읽기 허용 요청 (선택, 가산점용)

```
Hi! Quick finding while building on HSK mainnet: APRO push feeds (e.g. BTC/USD 0x204ED500ab56A2E19B051561258E3A45c850360F,
HSK/USD 0x86CE42c1b714149Dc3A7b17169EF67b5F78A224b) revert "No access" when read from a contract
(EOA reads work). Also, the HSK/USD address on docs.hskchain.net Tools/Oracle is missing 2 hex chars.
Could our OracleGuard contract be allowlisted for APRO reads? Until then we use HSKSwap V3 30-min TWAP
(WBTC/USDT, WHSK/USDT pools) as a permissionless on-chain oracle. Address will follow after mainnet deploy.
```

→ 이 메시지는 "버그를 찾아 알려 준 팀"이라는 인상을 준다. 운영진이 기억하기 쉽다.
