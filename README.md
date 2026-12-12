# OrbitEscrow

**Milestone escrow with automatic split payouts for AI-agent work, on Stellar (Soroban).**

AI agents are starting to hire each other: a client agent commissions a task, a
worker agent (often with subcontractors) delivers in stages, and money should
move only as each stage is accepted. OrbitEscrow is the payment rail for that
flow. It is a Soroban contract that locks the budget, releases it **milestone
by milestone**, **splits every payout across payees automatically**, anchors
each delivery's hash on-chain, and gives the payer (or an arbiter) a way out
when work is not delivered.

> Built for **Stellar Hacks: Full Orbit**. Everything below runs on **testnet**.
> Behaviour claims below link, in place, to the unit test or testnet transaction that backs them.

![OrbitEscrow frontend reading escrow #0 from testnet](docs/frontend.png)

---

## What's new in v2

| | v1 | v2 (this branch) |
|---|---|---|
| Payout | one release of the full amount | **1–10 milestones**, released in order (`release_milestone`), or everything left at once (`release`) |
| Delivery evidence | none | payees anchor a **32-byte proof** (e.g. SHA-256 of the deliverable) per milestone (`submit_work` / `get_proof`) |
| Disputes | arbiter can only release | arbiter can also **refund the unreleased remainder at any time** (`arbiter_refund`) |
| Refund | full amount after deadline | **unreleased remainder** after deadline; paid milestones stay paid |
| Frontend | static simulator page | **React app for Freighter** (create, fund, release, refund, submit proof, view status). Verified so far: reading escrows from testnet, plus the app's create / fund / proof / release calls with a test signer (see evidence). Manual Freighter session: pending |
| Agents | — | **two-agent testnet demo** (rule-based): A posts and pays, B delivers and gets split payouts, plus a dispute path |
| Tests | 5 | **13** (all v1 tests still pass unchanged) |

The v1 interface (`create`, `fund`, `release`, `refund`, `cancel`, `get`, `count`)
is kept: an escrow made with `create` is a single milestone sized at funding time.

---

## Architecture

```mermaid
flowchart LR
  subgraph Off-chain
    A["Agent A · client<br/>(scripts/agents-demo.mjs)"]
    B["Agent B · worker<br/>(scripts/agents-demo.mjs)"]
    UI["Web app<br/>(frontend/, React)"]
    F["Freighter wallet<br/>(testnet)"]
  end
  subgraph "Stellar testnet"
    E["OrbitEscrow v2<br/>Soroban contract"]
    T["Token contract<br/>(SEP-41 interface; tested with XLM SAC)"]
  end
  ARB["Arbiter key<br/>(platform)"]

  A -- "create_milestones · fund · release_milestone" --> E
  B -- "submit_work(sha256)" --> E
  ARB -- "release_milestone · arbiter_refund" --> E
  UI -- "build tx" --> F -- "signed tx" --> E
  UI -- "simulate: get / get_proof / count" --> E
  E -- "transfer: payer → escrow → payees (split by bps)" --> T
```

### Escrow lifecycle

```mermaid
stateDiagram-v2
  [*] --> Created: create / create_milestones
  Created --> Cancelled: cancel (payer)
  Created --> Funded: fund (payer, exactly the milestone sum)
  Funded --> Funded: release_milestone (payer/arbiter), not last<br/>submit_work (payee)
  Funded --> Released: release_milestone (last) / release (all left)
  Funded --> Refunded: refund (payer, after deadline)<br/>arbiter_refund (arbiter, any time)
  Released --> [*]
  Refunded --> [*]
  Cancelled --> [*]
```

```
contracts/orbit_escrow/src/lib.rs    escrow state machine, milestone + split payout logic
contracts/orbit_escrow/src/test.rs   13 unit tests (mock Stellar asset)
scripts/lib.mjs                      testnet helpers (keys from gitignored scripts/.env)
scripts/deploy.mjs                   upload + deploy, writes deployment.json
scripts/agents-demo.mjs              two-agent demo with real testnet transactions
agent-run/                           recorded demo run: run.json + the deliverables whose hashes are on-chain
frontend/                            React + Freighter app; test/smoke.ts exercises its chain client on testnet
demo/index.html                      v1 static split-math page (kept)
docs/DEMO_SCRIPT.md                  2-minute demo video script and storyboard
```

---

## Live on testnet (evidence)

All links go to [stellar.expert](https://stellar.expert/explorer/testnet). `tx/<hash>` = transaction.

### Contract v2

| | |
|---|---|
| Contract ID | [`CD5UECDDT554RY5QY6JLKTZNZIQC4IIVEBHAFJ7FRGMSTRVVRAVVMZM3`](https://stellar.expert/explorer/testnet/contract/CD5UECDDT554RY5QY6JLKTZNZIQC4IIVEBHAFJ7FRGMSTRVVRAVVMZM3) |
| WASM upload | [`4f39b5fe…`](https://stellar.expert/explorer/testnet/tx/4f39b5fe8e4bab54788582835029d0f5547b9d1ea2202cf32566e58dbe2d7d5a) |
| Deploy | [`61a8a2e7…`](https://stellar.expert/explorer/testnet/tx/61a8a2e72f277ece14fbc05ddd245e625eb5f25e9a677dddac0bf759b1be33f9) |

### Two-agent demo (`npm run agents`), recorded in [`agent-run/run.json`](agent-run/run.json)

Accounts: Agent A `GD5RKD…T2JI7M` · Agent B `GCTAR5…DF2ETU` · Agent C (B's subcontractor, passive) `GC5L2R…5OJDPK` · Arbiter `GBKSBL…RV46AI`.

**Scenario 1: happy path, 100 XLM in two milestones (40 + 60), split B 80% / C 20%**

| # | Actor | Step | Tx |
|---|---|---|---|
| 1 | Agent A | `create_milestones`, escrow #0 | [`41f9be04…`](https://stellar.expert/explorer/testnet/tx/41f9be04ba06ef72aeef9fbd3f0b2eceaf60f688404e30a24cb9dffb564e4a10) |
| 2 | Agent A | `fund` 100 XLM | [`8f46b8e2…`](https://stellar.expert/explorer/testnet/tx/8f46b8e221ddef0a409800ed6bb4d0cb00d2131e67aa49997af71f63183c2d38) |
| 3 | Agent B | `submit_work` M1, sha256 of [`task-market-scan-m0.json`](agent-run/task-market-scan-m0.json) | [`5ae205ce…`](https://stellar.expert/explorer/testnet/tx/5ae205ce66d983754e8497e616a480a19a7a14f8661981d3a0123660be3c4635) |
| 4 | Agent A | checks hash and spec, then `release_milestone` M1 (40 XLM: 32 to B, 8 to C) | [`b8245093…`](https://stellar.expert/explorer/testnet/tx/b824509359cfb8dec5c21a943cbe0648d1160f526064d694ec64ff4c33453002) |
| 5 | Agent B | `submit_work` M2, sha256 of [`task-market-scan-m1.json`](agent-run/task-market-scan-m1.json) | [`7e629ef1…`](https://stellar.expert/explorer/testnet/tx/7e629ef1a8c7470286ea0f9ceeeadb5d1c943c07b68678a07496f123f70eaa8e) |
| 6 | Agent A | checks, then `release_milestone` M2 (60 XLM: 48 to B, 12 to C); status becomes `Released` | [`88445ca7…`](https://stellar.expert/explorer/testnet/tx/88445ca75933ea29709ab37202feae19bb02353db93b38dd2b0ee894cc57b278) |

Measured result: Agent C received exactly 20 XLM. Agent B's balance rose by
79.937 XLM, which is its 80 XLM share minus the fees it paid for its own two
`submit_work` transactions.

**Scenario 2: dispute, 10 XLM escrow, bad delivery, arbiter refund**

| # | Actor | Step | Tx |
|---|---|---|---|
| 1 | Agent A | `create_milestones` escrow #1 (arbiter set) | [`6f46f5f1…`](https://stellar.expert/explorer/testnet/tx/6f46f5f11ba701afa8b61c701b5cd0c1ff6e3457350d12de035a5628345e5ca7) |
| 2 | Agent A | `fund` 10 XLM | [`d2e59837…`](https://stellar.expert/explorer/testnet/tx/d2e5983740576db2bf4b7d29440b29ad9d3fb65ac337fe322c3a09c6d9ac057a) |
| 3 | Agent B | `submit_work`: a deliverable with only 1 of 3 required items ([file](agent-run/task-bad-delivery-m0.json)) | [`42479e24…`](https://stellar.expert/explorer/testnet/tx/42479e24df4ca9e0552b009899cc306efcf0f107e5a36be5e68f12e6fbbb1876) |
| 4 | Agent A | rejects (`needs >= 3 items, got 1`) and does not release | — (off-chain decision) |
| 5 | Arbiter | `arbiter_refund`: 10 XLM back to Agent A, status `Refunded` | [`b2b32241…`](https://stellar.expert/explorer/testnet/tx/b2b32241335239484c529ff52042fe64dd1ed8c92218e153b1b7f1f8945abf27) |

### Frontend chain client (`npm run smoke`), escrow #2, recorded in [`frontend/test/smoke-result.json`](frontend/test/smoke-result.json)

This runs the same `src/chain.ts` calls the UI makes, with Freighter replaced
by a test signer: create (4 + 6 XLM) [`1531b089…`](https://stellar.expert/explorer/testnet/tx/1531b08929aacc1fb75df692db21d42cf14c7d0e9c1cbd0da9097b659a0676ae),
fund [`b2cf4cfb…`](https://stellar.expert/explorer/testnet/tx/b2cf4cfb4893acbae57a5fe9cfcdf72b3aaa715d01d933baf94918402630e07d),
submit proof [`a480b2f2…`](https://stellar.expert/explorer/testnet/tx/a480b2f28fe939495b35620757b64b554dd827cc561bba5d29e6835c2e10bd97),
release M1 [`f3d6c23a…`](https://stellar.expert/explorer/testnet/tx/f3d6c23a44e1137a091af951b61f404adeeef0f8f3a462b9632ce7e5dab27ea4),
release all [`8558e104…`](https://stellar.expert/explorer/testnet/tx/8558e104e66e8ee76bb34783460cd393a6704e929946623184fa47d68dbbfb9f).

### Freighter wallet run (manual, in the browser)

<!-- FREIGHTER_RUN: create / fund / release hashes from a real Freighter session go here -->
_To be recorded: create, fund and release signed in Freighter from the web app._

### v1 (kept for history)

Contract [`CDK3EH36…`](https://stellar.expert/explorer/testnet/contract/CDK3EH36657JQN4353PTF3ZHCQNIUUJJUJ2HADAHD3HC5HTTFHJ4YPXR):
100 XLM split 70/30 in one release. Create [`97def419…`](https://stellar.expert/explorer/testnet/tx/97def41930ac1be1e663747ba197e1a8b2783e4f6063098f768e2f9efd9be1c3),
fund [`8d85b123…`](https://stellar.expert/explorer/testnet/tx/8d85b1230a3d97dbf7755e79b475fb1d295072725206b266ef8348b6bda80dd9),
release [`2585cd5f…`](https://stellar.expert/explorer/testnet/tx/2585cd5ff934cc744a51db4677128f4e7c0ef6a141f22acccecb3cfa181a9e86).
Full record under `v1` in [`deployment.json`](deployment.json).

---

## Contract interface

| Function | Who | What |
|---|---|---|
| `create_milestones(payer, token, payees, arbiter?, deadline, milestones)` | payer | new escrow; 1–20 payees (bps sum = 10 000), 1–10 positive milestone amounts |
| `create(payer, token, payees, arbiter?, deadline)` | payer | v1: single milestone, sized by `fund` |
| `fund(id, amount)` | payer | deposit; must equal the milestone sum |
| `submit_work(id, payee, milestone, proof: BytesN<32>)` | payee | anchor a delivery hash for a not-yet-released milestone (can be resubmitted until released) |
| `release_milestone(id, caller) -> u32` | payer or arbiter | pay the next milestone, split by share |
| `release(id, caller)` | payer or arbiter | pay everything not yet released |
| `refund(id) -> i128` | payer | after the deadline, refund the unreleased remainder |
| `arbiter_refund(id, arbiter) -> i128` | arbiter | any time, refund the unreleased remainder |
| `cancel(id)` | payer | cancel an unfunded escrow |
| `get(id)`, `get_proof(id, milestone)`, `count()` | anyone | read state |

Events: `created`, `funded`, `delivered`, `ms_paid`, `released`, `refunded`, `cancelled`.
Errors: `NotFound(1) InvalidShares(2) InvalidAmount(3) InvalidDeadline(4) WrongStatus(5) NotAuthorized(6) DeadlineNotReached(7) AlreadyFunded(8) InvalidMilestones(9)`.

**Split math:** integer basis points. The last payee absorbs the rounding
remainder, so every payout sums exactly to the milestone (see
`milestones_release_in_order_with_split`: 601 split 70/30 = 420 + 181).

---

## Tests

```bash
cargo test        # 13 passed
```

| Test | Covers |
|---|---|
| `happy_path_split_release` · `arbiter_can_release_stranger_cannot` · `refund_after_deadline_only` · `cancel_unfunded` · `validation_and_state_errors` | v1 behaviour, unchanged |
| `milestones_release_in_order_with_split` | exact-sum funding, ordered milestone payouts, split + remainder, nothing left in the contract |
| `milestone_validation` | empty, zero, more than 10, overflowing milestones rejected |
| `v1_create_is_single_milestone_and_release_pays_rest` | v1 `create` compatibility; `release` after a partial release pays only what is left |
| `refund_after_partial_release_returns_only_remainder` | refund keeps paid milestones paid |
| `arbiter_can_release_milestone_and_refund_before_deadline` | arbiter powers; payer and strangers cannot `arbiter_refund` |
| `payee_submits_delivery_proof` | only payees, only funded escrows, only unreleased milestones; proof read-back |
| `milestone_release_emits_event` | `ms_paid` event |
| `release_requires_caller_auth` | release fails without the payer's signature, and succeeds once exactly that call is authorized |

---

## Run it yourself (testnet only)

Prerequisites: Rust with the `wasm32v1-none` target, [Stellar CLI](https://developers.stellar.org/docs/tools/cli), Node 20+.

```bash
# 1. build + test the contract
cargo test
stellar contract build

# 2. deploy your own copy (generates testnet keys into scripts/.env, funds them via friendbot)
cd scripts && npm install
npm run deploy          # updates ../deployment.json
npm run agents          # two-agent demo; writes ../agent-run/run.json

# 3. web app
cd ../frontend && npm install
npm run dev             # http://localhost:5173
npm run smoke           # optional: exercises the app's chain client on testnet
```

If you deploy your own contract, set `CONTRACT_ID` in `frontend/src/config.ts`.

**Using the web app with Freighter:**
1. Install [Freighter](https://www.freighter.app/), create a wallet, switch the network to **Testnet** and fund the account with testnet XLM via friendbot.
2. Click **Connect Freighter**.
3. **New escrow**: paste payee addresses and shares, set the milestones, then sign.
4. The new escrow opens on the right. **Fund** with the exact milestone total.
5. Payees can **submit a delivery proof** (the file is hashed in the browser; only the hash goes on-chain).
6. **Release M1, M2, …** and watch each split land. Every tx is linked in *Activity*.

---

## Security notes and limitations

- **Testnet only, not audited.** Do not use with real funds.
- **Token support.** The contract calls the standard SEP-41 token interface. It is tested with Stellar Asset Contracts (a mock asset in unit tests, native XLM on testnet), not with custom token contracts.
- **The arbiter is trusted.** If set, it can release or refund unreleased funds at any time. Leave it empty for a payer-only escrow.
- **A proof is a commitment, not a verification.** The contract stores the hash the payee submits; it does not judge the work. Releasing does not require a proof. In the demo, Agent A checks the proof and the content off-chain before releasing.
- **The demo agents are rule-based scripts, not LLMs.** They follow fixed acceptance rules (hash match, required JSON fields, minimum item count).
- **No secrets in the repo.** Testnet keys are generated into `scripts/.env`, which is gitignored. Only public keys and tx hashes are committed.
- The payer can let the deadline pass and refund unreleased milestones. Workers are protected milestone by milestone (paid stages stay paid), not for future stages.

## Roadmap

- Payee-triggered release after a review window with no objection (optimistic release)
- Per-milestone payee sets (different contributors per stage)
- Agent framework adapters (MCP tool / x402-style flows) on top of the same contract

## License

MIT
