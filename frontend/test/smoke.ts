// Smoke test of the frontend's chain client (src/chain.ts) against testnet:
// the same calls the UI makes, with Freighter replaced by freighter-mock.ts.
import { readFileSync, writeFileSync } from "node:fs";
import { Keypair } from "@stellar/stellar-sdk";
import { invoke, getEscrow, getProof, sc, parseXlm, sha256File, toHex } from "../src/chain";
import { XLM_SAC } from "../src/config";

const env = Object.fromEntries(readFileSync(new URL("../../scripts/.env", import.meta.url), "utf8")
  .split("\n").filter((l) => l.includes("=")).map((l) => [l.split("=")[0], l.slice(l.indexOf("=") + 1).trim()]));
const pk = (k: string) => Keypair.fromSecret(env[k]).publicKey();
const payer = pk("AGENT_A_SECRET"), worker = pk("AGENT_B_SECRET"), sub = pk("AGENT_C_SECRET");
const txs: Record<string, string> = {};

const ms = [parseXlm("4"), parseXlm("6")];
const c = await invoke(payer, "create_milestones", [
  sc.addr(payer), sc.addr(XLM_SAC), sc.vec([sc.payee(worker, 7000), sc.payee(sub, 3000)]), sc.none(),
  sc.u64(BigInt(Math.floor(Date.now() / 1000) + 86_400)), sc.vec(ms.map(sc.i128)),
]);
const id = BigInt(c.value); txs.create = c.hash;
txs.fund = (await invoke(payer, "fund", [sc.u64(id), sc.i128(ms[0] + ms[1])])).hash;
const file = new File([`deliverable for escrow ${id}`], "delivery.txt");
const h = await sha256File(file);
txs.submit_work = (await invoke(worker, "submit_work", [sc.u64(id), sc.addr(worker), sc.u32(0), sc.bytes(h)])).hash;
if ((await getProof(id, 0)) !== toHex(h)) throw new Error("proof mismatch");
txs.release_milestone = (await invoke(payer, "release_milestone", [sc.u64(id), sc.addr(payer)])).hash;
txs.release_all = (await invoke(payer, "release", [sc.u64(id), sc.addr(payer)])).hash;
const e = await getEscrow(id);
if (e.status !== "Released" || e.released_amount !== ms[0] + ms[1]) throw new Error("bad final state " + e.status);
const out = { escrowId: id.toString(), finalStatus: e.status, txs };
writeFileSync(new URL("./smoke-result.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify(out, null, 2));
