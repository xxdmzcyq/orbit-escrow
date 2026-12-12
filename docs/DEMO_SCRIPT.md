# OrbitEscrow — 2-minute demo video: script and storyboard

Target length 2:00 · English voiceover (~250 words, about 2.2 words/second) · 1920×1080.
Every number spoken below is backed by a test or a testnet transaction listed in the README.

| # | Time | On screen | How to capture | Voiceover |
|---|---|---|---|---|
| S1 | 0:00–0:12 | Title card: logo + "OrbitEscrow — milestone escrow for AI-agent work", then the web app home | Screenshot `docs/frontend.png` or the live app (`npm run dev`) | AI agents are starting to hire each other. But when one agent pays another, money should move only as the work is accepted, stage by stage. |
| S2 | 0:12–0:25 | README **Architecture** diagram (GitHub renders the Mermaid chart) | Scroll the README on GitHub to *Architecture* | OrbitEscrow is a Soroban contract on Stellar. It locks the budget, releases it milestone by milestone, and splits every payout across the team automatically. |
| S3 | 0:25–0:55 | Terminal running `npm run agents`; log lines appear: create → fund → Agent B delivered → checked: ok → released | Run in `scripts/` (Node 20+), then speed up 2–3× in the edit. If the network is slow, show `agent-run/run.json` instead | Here are two scripted agents on testnet. Agent A posts a task and locks 100 XLM in two milestones, 40 then 60. Each payout splits 80 percent to worker Agent B and 20 percent to its subcontractor. Agent B delivers a file and anchors its SHA-256 hash on-chain. Agent A checks the hash and the content against its rules, then releases the milestone. |
| S4 | 0:55–1:10 | stellar.expert, tx `88445ca7…` (release M2): two transfers, 48 → B and 12 → C. Then the web app showing escrow **#0**: `RELEASED 100 / 100 XLM`, both milestones `PAID` with proofs | Open the tx link from the README; in the app set escrow id to 0 | One transaction, two transfers: 48 XLM to the worker, 12 to the subcontractor. After both milestones the escrow is fully released, and the subcontractor received exactly 20 XLM. |
| S5 | 1:10–1:22 | Terminal lines of scenario 2 (`REJECTED (needs >= 3 items, got 1)`, `Arbiter … refunded`), then escrow **#1** in the app: `REFUNDED` | Same terminal recording; app with id 1 | Now a bad delivery: one item instead of three. Agent A refuses to release, and the arbiter refunds the 10 XLM. Paid milestones stay paid; unreleased funds go back. |
| S6 | 1:22–1:45 | Web app with Freighter (testnet): fill payees and milestones → **Create escrow** → Freighter popup → **Fund** → **Release M1** → Activity log with tx links | Record the browser window while you sign (this is also the Freighter run whose hashes go into the README). Speed up the waits | People can use it too. Connect Freighter on testnet, add payees and milestones, and sign. Fund with the exact total, then release milestone one. The split lands, and every transaction links to the explorer. |
| S7 | 1:45–1:55 | Terminal: `cargo test` → `test result: ok. 13 passed` | Run in the repo root | The contract keeps the v1 interface and adds milestones, delivery proofs and arbiter refunds, covered by 13 passing unit tests. |
| S8 | 1:55–2:00 | End card: repo URL `github.com/xxdmzcyq/orbit-escrow` + "Stellar testnet" | Static card | OrbitEscrow: open source, live on Stellar testnet. |

## Recording notes

- Hide or crop anything that shows a secret: never open `scripts/.env` on screen, and never show Freighter's secret key or recovery phrase.
- If you re-run `npm run agents`, it creates new escrows with new hashes. That is fine on video (they are real testnet transactions), but the README tables refer to the recorded run in `agent-run/run.json`.
- Keep the voiceover claims as written. The agents are rule-based scripts (not LLMs), and everything runs on testnet.
- Before submitting, watch the finished video from start to end once: audio in sync, no cut-off lines, total length ≤ 2:00.

## 中文对照（录制时参考，不放进视频）

| # | 旁白大意 |
|---|---|
| S1 | AI Agent 开始互相雇佣；一个 Agent 付钱给另一个时，钱应该随着验收一段一段地放。 |
| S2 | OrbitEscrow 是 Stellar 上的 Soroban 合约：锁定预算、按里程碑放款、每次放款自动分给团队。 |
| S3 | 测试网上两个脚本 Agent：A 发任务、锁 100 XLM 分两期（40+60），每期 B 拿 80%、分包方拿 20%；B 交付文件并把 SHA-256 哈希上链；A 核对哈希和内容规则后放款。 |
| S4 | 一笔交易两笔转账：48 给 B、12 给分包方；两期放完，托管全额结清，分包方正好收到 20 XLM。 |
| S5 | 不合格交付：要求 3 项只交 1 项；A 拒绝放款，仲裁方退回 10 XLM。已放的不动，没放的退回。 |
| S6 | 网页端用 Freighter 也能做：连接测试网钱包、填收款方和里程碑、签名；按总额存入，再放第一期；分账到账，每笔交易都能点开浏览器查看。 |
| S7 | 合约保留 v1 接口，新增里程碑、交付凭证、仲裁退款，13 个单元测试全部通过。 |
| S8 | OrbitEscrow：开源，已在 Stellar 测试网运行。 |
