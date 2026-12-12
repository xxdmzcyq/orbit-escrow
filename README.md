# OrbitEscrow

**Milestone escrow with automatic split payouts for AI-agent work, on Stellar.**

AI agents are starting to hire each other: a client agent commissions a task,
a worker agent (or a team of agents) delivers, and payment should move only
when the work is accepted. OrbitEscrow is the payment rail for that flow —
a Soroban smart contract that holds funds in escrow and splits them across
payees automatically on release.

## How it works

1. **Create** — the payer defines an escrow: a token (XLM, USDC, any Stellar
   asset), 1–20 payees with shares in basis points (must sum to 100%), an
   optional arbiter, and a deadline.
2. **Fund** — the payer deposits into the contract. Funds are locked.
3. **Release** — when the work is accepted, the payer (or the arbiter, e.g.
   an agent platform that verified delivery) releases. The contract splits
   the balance across payees by share in a single transaction; rounding
   remainder goes to the last payee so nothing is left behind.
4. **Refund** — if the deadline passes without release, the payer reclaims
   the full amount. Unfunded escrows can be cancelled.

Every state change emits an on-chain event (`created`, `funded`, `released`,
`refunded`, `cancelled`) so agents and indexers can follow along.

## Live on testnet

| | |
|---|---|
| Contract ID | `CDK3EH36657JQN4353PTF3ZHCQNIUUJJUJ2HADAHD3HC5HTTFHJ4YPXR` |
| Explorer | https://stellar.expert/explorer/testnet/contract/CDK3EH36657JQN4353PTF3ZHCQNIUUJJUJ2HADAHD3HC5HTTFHJ4YPXR |
| Deploy tx | `755797ea8d3b0760bc96196e0a57b1919c8a812cf45c92770d7d27386bf0d256` |
| Demo escrow | 100 XLM split 70/30 — create `97def419…`, fund `8d85b123…`, release `2585cd5f…` |

## Contract interface

```rust
create(payer, token, payees: Vec<Payee>, arbiter: Option<Address>, deadline: u64) -> u64
fund(id: u64, amount: i128)
release(id: u64, caller: Address)   // payer or arbiter
refund(id: u64)                     // payer, after deadline
cancel(id: u64)                     // payer, before funding
get(id: u64) -> Escrow
count() -> u64
```

## Build & test

Prerequisites: Rust (stable) with the `wasm32v1-none` target, and the
[Stellar CLI](https://developers.stellar.org/docs/tools/cli).

```bash
rustup target add wasm32v1-none
cargo test                 # 5 unit tests: split math, arbiter auth,
                           # refund timing, validation, cancel
stellar contract build     # -> target/wasm32v1-none/release/orbit_escrow.wasm
```

## Deploy & run the demo (testnet)

```bash
stellar keys generate payer --network testnet --fund   # Friendbot test XLM
stellar contract deploy \
  --wasm target/wasm32v1-none/release/orbit_escrow.wasm \
  --source payer --network testnet
```

Or run the scripted end-to-end demo (deploy → create → fund → release →
verify balances), which is how the testnet deployment above was produced:

```bash
cd scripts && npm install && node deploy.mjs
```

## Architecture

```
contracts/orbit_escrow/   Soroban contract (Rust, soroban-sdk 29)
  src/lib.rs              escrow state machine + split payout logic
  src/test.rs             unit tests with a mock Stellar asset
scripts/deploy.mjs        testnet deploy + full lifecycle demo (JS SDK)
demo/index.html           static demo page: lifecycle, split-math simulator, testnet proof links
deployment.json           recorded testnet deployment and tx hashes
```

Design notes:

- **Auth** — every mutating call requires the relevant party's authorization
  (`require_auth`); release accepts payer or arbiter only.
- **Split math** — integer basis-point shares; the last payee absorbs the
  rounding remainder, so payouts always sum to the escrowed amount.
- **Storage** — escrows live in persistent storage with TTL extension on
  every write.
- **Token-agnostic** — works with any SEP-41 token, including the native
  XLM asset contract and USDC.

## Roadmap

- Web demo UI with Freighter signing (a static split-math simulator page is in `demo/`)
- Partial milestone releases (release a percentage per milestone)
- Agent-to-agent demo: two agents negotiate, escrow, deliver, settle

## License

MIT
