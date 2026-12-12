// Two-agent demo on Stellar testnet — real transactions, rule-based agents (no LLM).
//
//   Agent A (client)  posts a task, creates a 2-milestone escrow, funds it,
//                     verifies each delivery and releases milestone by milestone.
//   Agent B (worker)  produces each deliverable, anchors its SHA-256 on-chain
//                     with submit_work, and gets paid automatically.
//   Payees: Agent B 80%, Agent C (B's data subcontractor, passive) 20%.
//   Arbiter: a platform key, used only in the dispute scenario.
//
// Scenario 2 (dispute): B delivers work that fails A's acceptance rule, A refuses
// to release, and the arbiter refunds A. Every step prints its tx hash; the run is
// recorded to agent-run/run.json. Keys: scripts/.env (gitignored, testnet only).
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Contract, xdr, scValToNative } from "@stellar/stellar-sdk";
import {
  loadKey, ensureFunded, submit, view, addr, u32, u64, i128, payee, json, XLM, NATIVE_TOKEN,
} from "./lib.mjs";

const deployment = JSON.parse(readFileSync(new URL("../deployment.json", import.meta.url), "utf8"));
const CONTRACT = process.env.CONTRACT_ID ?? deployment.contractId;
const contract = new Contract(CONTRACT);
const OUT_DIR = new URL("../agent-run/", import.meta.url).pathname;
mkdirSync(OUT_DIR, { recursive: true });

const A = loadKey("agent_a");
const B = loadKey("agent_b");
const C = loadKey("agent_c");
const ARB = loadKey("arbiter");
for (const k of [A, B, C, ARB]) await ensureFunded(k);

const log = [];
const step = (actor, action, hash, extra = {}) => {
  log.push({ actor, action, tx: hash, ...extra });
  console.log(`[${actor}] ${action}${hash ? `  tx ${hash}` : ""}`);
};
const xlmBalance = async (kp) => view(NATIVE_TOKEN, "balance", [addr(kp)], A);
const st = (s) => (Array.isArray(s) ? s[0] : s);
const sha256 = (buf) => createHash("sha256").update(buf).digest();

// ---------------- Agent B: worker ----------------
const agentB = {
  /** Produce the deliverable for a milestone. `good=false` simulates sloppy work. */
  produce(task, milestone, good = true) {
    const items = task.topics.map((t, i) => ({ rank: i + 1, topic: t, note: `summary of ${t}` }));
    const body = { task_id: task.id, milestone, items: good ? items : items.slice(0, 1) };
    if (good) body.sources = task.topics.length;
    const file = `${OUT_DIR}${task.id}-m${milestone}.json`;
    writeFileSync(file, JSON.stringify(body, null, 2) + "\n");
    return file;
  },
  async deliver(escrowId, task, milestone, good = true) {
    const file = this.produce(task, milestone, good);
    const proof = sha256(readFileSync(file));
    const r = await submit(
      contract.call("submit_work", u64(escrowId), addr(B), u32(milestone), xdr.ScVal.scvBytes(proof)),
      B,
    );
    step("Agent B", `delivered milestone ${milestone} (${file.split("/").pop()}, sha256 ${proof.toString("hex").slice(0, 12)}…)`, r.hash);
    return file;
  },
};

// ---------------- Agent A: client ----------------
const agentA = {
  /** Acceptance rule: on-chain proof must match the file, and the JSON must meet the spec. */
  async verify(escrowId, task, milestone, file) {
    const onchain = await view(CONTRACT, "get_proof", [u64(escrowId), u32(milestone)], A);
    const local = sha256(readFileSync(file));
    if (!onchain || Buffer.compare(Buffer.from(onchain), local) !== 0) return "proof mismatch";
    const d = JSON.parse(readFileSync(file, "utf8"));
    if (d.task_id !== task.id || d.milestone !== milestone) return "wrong task/milestone";
    if (!Array.isArray(d.items) || d.items.length < task.minItems) return `needs >= ${task.minItems} items, got ${d.items?.length ?? 0}`;
    if (d.sources !== task.topics.length) return "missing sources count";
    return "ok";
  },
  async createEscrow(milestonesXlm, withArbiter) {
    const deadline = Math.floor(Date.now() / 1000) + 7 * 86_400;
    const ms = xdr.ScVal.scvVec(milestonesXlm.map((x) => i128(BigInt(x) * XLM)));
    const r = await submit(
      contract.call(
        "create_milestones", addr(A), addr(NATIVE_TOKEN),
        xdr.ScVal.scvVec([payee(B, 8000), payee(C, 2000)]),
        withArbiter ? addr(ARB) : xdr.ScVal.scvVoid(),
        u64(deadline), ms,
      ),
      A,
    );
    const id = scValToNative(r.returnValue);
    step("Agent A", `created escrow #${id}: milestones ${milestonesXlm.join(" + ")} XLM, split B 80% / C 20%`, r.hash);
    return id;
  },
  async fund(id, totalXlm) {
    const r = await submit(contract.call("fund", u64(id), i128(BigInt(totalXlm) * XLM)), A);
    step("Agent A", `funded escrow #${id} with ${totalXlm} XLM`, r.hash);
  },
  async release(id, milestone) {
    const r = await submit(contract.call("release_milestone", u64(id), addr(A)), A);
    step("Agent A", `verified + released milestone ${milestone} of escrow #${id}`, r.hash);
  },
};

// ================= Scenario 1: happy path, 2 milestones =================
const task = { id: "task-market-scan", topics: ["XLM", "USDC", "EURC"], minItems: 3 };
step("Agent A", `posted task "${task.id}": JSON summary of ${task.topics.join(", ")}, >= ${task.minItems} items`);

const before = { B: await xlmBalance(B), C: await xlmBalance(C) };
const id1 = await agentA.createEscrow([40, 60], true);
await agentA.fund(id1, 100);

for (const m of [0, 1]) {
  const file = await agentB.deliver(id1, task, m);
  const verdict = await agentA.verify(id1, task, m, file);
  step("Agent A", `checked milestone ${m}: ${verdict}`);
  if (verdict !== "ok") throw new Error("unexpected rejection in happy path");
  await agentA.release(id1, m);
}
const after = { B: await xlmBalance(B), C: await xlmBalance(C) };
const state1 = await view(CONTRACT, "get", [u64(id1)], A);
const paid = { B: after.B - before.B, C: after.C - before.C };
step("chain", `escrow #${id1} status ${st(state1.status)}; B received ${Number(paid.B) / 1e7} XLM (net of its own tx fees), C received ${Number(paid.C) / 1e7} XLM`);

// ================= Scenario 2: dispute -> arbiter refund =================
const task2 = { id: "task-bad-delivery", topics: ["XLM", "USDC", "EURC"], minItems: 3 };
step("Agent A", `posted task "${task2.id}"`);
const id2 = await agentA.createEscrow([10], true);
await agentA.fund(id2, 10);
const badFile = await agentB.deliver(id2, task2, 0, false);
const verdict2 = await agentA.verify(id2, task2, 0, badFile);
step("Agent A", `checked milestone 0: REJECTED (${verdict2}) — raises dispute with arbiter, no release`);
const aBefore = await xlmBalance(A);
const refund = await submit(contract.call("arbiter_refund", u64(id2), addr(ARB)), ARB);
const aAfter = await xlmBalance(A);
step("Arbiter", `reviewed dispute, refunded escrow #${id2} to Agent A (+${Number(aAfter - aBefore) / 1e7} XLM)`, refund.hash);
const state2 = await view(CONTRACT, "get", [u64(id2)], A);

const record = {
  network: "testnet",
  contractId: CONTRACT,
  ranAt: new Date().toISOString(),
  accounts: { agentA: A.publicKey(), agentB: B.publicKey(), agentC: C.publicKey(), arbiter: ARB.publicKey() },
  scenario1: {
    escrowId: id1.toString(), milestonesXlm: [40, 60], split: "B 80% / C 20%",
    finalStatus: st(state1.status), releasedStroops: state1.released_amount.toString(),
    receivedStroops: { agentC: paid.C.toString() },
  },
  scenario2: { escrowId: id2.toString(), rejection: verdict2, finalStatus: st(state2.status) },
  steps: log,
  explorerTx: "https://stellar.expert/explorer/testnet/tx/",
};
writeFileSync(`${OUT_DIR}run.json`, json(record) + "\n");
console.log(`\nrecorded agent-run/run.json (${log.filter((l) => l.tx).length} transactions)`);
