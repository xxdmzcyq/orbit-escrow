// Thin client for OrbitEscrow: read via simulation, write via Freighter signing.
import {
  rpc, TransactionBuilder, Contract, Address, nativeToScVal, scValToNative, xdr,
} from "@stellar/stellar-sdk";
import { isConnected, requestAccess, getNetwork, signTransaction } from "@stellar/freighter-api";
import { CONTRACT_ID, RPC_URL, PASSPHRASE, READ_SOURCE } from "./config";

export const server = new rpc.Server(RPC_URL);
const contract = new Contract(CONTRACT_ID);

export type Status = "Created" | "Funded" | "Released" | "Refunded" | "Cancelled";
export interface Payee { address: string; share_bps: number }
export interface Escrow {
  payer: string;
  token: string;
  payees: Payee[];
  arbiter?: string;
  amount: bigint;
  deadline: bigint;
  status: Status;
  milestones: bigint[];
  released_count: number;
  released_amount: bigint;
}

export const sc = {
  addr: (a: string) => new Address(a).toScVal(),
  u32: (n: number) => nativeToScVal(n, { type: "u32" }),
  u64: (n: bigint | number) => nativeToScVal(BigInt(n), { type: "u64" }),
  i128: (n: bigint) => nativeToScVal(n, { type: "i128" }),
  none: () => xdr.ScVal.scvVoid(),
  bytes: (b: Uint8Array) => xdr.ScVal.scvBytes(b as any),
  vec: (v: xdr.ScVal[]) => xdr.ScVal.scvVec(v),
  payee: (address: string, bps: number) =>
    xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: nativeToScVal("address", { type: "symbol" }), val: new Address(address).toScVal() }),
      new xdr.ScMapEntry({ key: nativeToScVal("share_bps", { type: "symbol" }), val: nativeToScVal(bps, { type: "u32" }) }),
    ]),
};

// ---------- wallet ----------
export async function connectWallet(): Promise<string> {
  const c = await isConnected();
  if (!c.isConnected) throw new Error("Freighter not detected. Install the Freighter extension and reload.");
  const r = await requestAccess();
  if (r.error) throw new Error(String(r.error.message ?? r.error));
  return r.address;
}

export async function walletNetwork(): Promise<string> {
  const n = await getNetwork();
  return n.error ? "UNKNOWN" : n.networkPassphrase === PASSPHRASE ? "TESTNET" : n.network;
}

// ---------- reads ----------
async function simulate(method: string, args: xdr.ScVal[]) {
  const source = await server.getAccount(READ_SOURCE);
  const tx = new TransactionBuilder(source, { fee: "100", networkPassphrase: PASSPHRASE })
    .addOperation(contract.call(method, ...args)).setTimeout(30).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(friendlyError(sim.error));
  return sim.result ? scValToNative(sim.result.retval) : undefined;
}

export async function getEscrow(id: bigint): Promise<Escrow> {
  const e = await simulate("get", [sc.u64(id)]);
  return {
    ...e,
    arbiter: e.arbiter ?? undefined,
    status: (Array.isArray(e.status) ? e.status[0] : e.status) as Status,
    payees: e.payees.map((p: any) => ({ address: p.address, share_bps: Number(p.share_bps) })),
    released_count: Number(e.released_count),
  };
}

export async function getCount(): Promise<bigint> {
  return BigInt(await simulate("count", []));
}

export async function getProof(id: bigint, milestone: number): Promise<string | null> {
  const p = await simulate("get_proof", [sc.u64(id), sc.u32(milestone)]);
  return p ? toHex(p) : null;
}

// ---------- writes (signed in Freighter) ----------
export async function invoke(source: string, method: string, args: xdr.ScVal[]) {
  const account = await server.getAccount(source);
  let tx = new TransactionBuilder(account, { fee: "1000000", networkPassphrase: PASSPHRASE })
    .addOperation(contract.call(method, ...args)).setTimeout(180).build();
  try {
    tx = await server.prepareTransaction(tx);
  } catch (e: any) {
    throw new Error(friendlyError(String(e?.message ?? e)));
  }
  const signed = await signTransaction(tx.toXDR(), { networkPassphrase: PASSPHRASE, address: source });
  if (signed.error) throw new Error(String(signed.error.message ?? signed.error));
  const sent = await server.sendTransaction(TransactionBuilder.fromXDR(signed.signedTxXdr, PASSPHRASE));
  if (sent.status === "ERROR") throw new Error("Transaction rejected by the network");
  let res = await server.getTransaction(sent.hash);
  while (res.status === "NOT_FOUND") {
    await new Promise((r) => setTimeout(r, 1500));
    res = await server.getTransaction(sent.hash);
  }
  if (res.status !== "SUCCESS") throw new Error(`Transaction ${sent.hash} failed`);
  return { hash: sent.hash, value: res.returnValue ? scValToNative(res.returnValue) : undefined };
}

// ---------- utils ----------
const ERRORS: Record<number, string> = {
  1: "Escrow not found", 2: "Shares must be 1–20 payees summing to 100%", 3: "Invalid amount (must equal the milestone total)",
  4: "Deadline must be in the future", 5: "Action not allowed in the current status", 6: "This wallet is not authorized for that action",
  7: "Deadline not reached yet", 8: "Escrow already funded", 9: "Invalid milestones (1–10 positive amounts)",
};
export function friendlyError(msg: string): string {
  const m = msg.match(/Error\(Contract, #(\d+)\)/);
  return m ? `${ERRORS[Number(m[1])] ?? "Contract error"} (#${m[1]})` : msg.split("\n")[0].slice(0, 200);
}
export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export async function sha256File(f: File): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", await f.arrayBuffer()));
}
export const short = (s: string, n = 4) => (s.length > 2 * n + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);
export function fmtXlm(stroops: bigint): string {
  const neg = stroops < 0n; const v = neg ? -stroops : stroops;
  const whole = v / 10_000_000n; const frac = (v % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}
export function parseXlm(s: string): bigint {
  const t = s.trim(); if (!/^\d+(\.\d{1,7})?$/.test(t)) throw new Error(`Invalid XLM amount: "${s}"`);
  const [w, f = ""] = t.split("."); return BigInt(w) * 10_000_000n + BigInt(f.padEnd(7, "0"));
}
