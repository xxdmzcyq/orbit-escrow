// Shared testnet helpers for OrbitEscrow scripts.
// Keys are testnet-only and live in scripts/.env (gitignored). Secrets are never printed.
import { readFileSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import {
  rpc, Keypair, TransactionBuilder, Networks, Address, nativeToScVal,
  scValToNative, xdr, Contract,
} from "@stellar/stellar-sdk";

export const RPC_URL = "https://soroban-testnet.stellar.org";
export const PASSPHRASE = Networks.TESTNET;
export const NATIVE_TOKEN = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"; // XLM SAC on testnet
export const server = new rpc.Server(RPC_URL);

const ENV_FILE = new URL("./.env", import.meta.url).pathname;

function readEnv() {
  if (!existsSync(ENV_FILE)) return {};
  return Object.fromEntries(
    readFileSync(ENV_FILE, "utf8").split("\n").filter((l) => l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
  );
}

/** Load a named testnet key from scripts/.env, generating it on first use. */
export function loadKey(name) {
  const env = readEnv();
  const k = `${name.toUpperCase()}_SECRET`;
  if (process.env[k]) return Keypair.fromSecret(process.env[k]);
  if (env[k]) return Keypair.fromSecret(env[k]);
  const kp = Keypair.random();
  env[k] = kp.secret();
  writeFileSync(ENV_FILE, Object.entries(env).map(([a, b]) => `${a}=${b}`).join("\n") + "\n", { mode: 0o600 });
  chmodSync(ENV_FILE, 0o600);
  return kp;
}

export async function ensureFunded(kp) {
  try {
    await server.getAccount(kp.publicKey());
  } catch {
    const res = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
    if (!res.ok) throw new Error(`friendbot failed for ${kp.publicKey()}`);
  }
}

/** Build, simulate, sign and submit one operation; wait for the result. */
export async function submit(op, signer) {
  const account = await server.getAccount(signer.publicKey());
  let tx = new TransactionBuilder(account, { fee: "1000000", networkPassphrase: PASSPHRASE })
    .addOperation(op).setTimeout(120).build();
  tx = await server.prepareTransaction(tx);
  tx.sign(signer);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`send failed: ${JSON.stringify(sent.errorResult)}`);
  let result = await server.getTransaction(sent.hash);
  while (result.status === "NOT_FOUND") {
    await new Promise((r) => setTimeout(r, 1500));
    result = await server.getTransaction(sent.hash);
  }
  if (result.status !== "SUCCESS") throw new Error(`tx ${sent.hash} status ${result.status}`);
  return { hash: sent.hash, returnValue: result.returnValue };
}

/** Read-only contract call via simulation. */
export async function view(contractId, method, args, source) {
  const account = await server.getAccount(source.publicKey());
  const tx = new TransactionBuilder(account, { fee: "100", networkPassphrase: PASSPHRASE })
    .addOperation(new Contract(contractId).call(method, ...args)).setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return scValToNative(sim.result.retval);
}

export const addr = (kp) => new Address(typeof kp === "string" ? kp : kp.publicKey()).toScVal();
export const u32 = (n) => nativeToScVal(n, { type: "u32" });
export const u64 = (n) => nativeToScVal(n, { type: "u64" });
export const i128 = (n) => nativeToScVal(BigInt(n), { type: "i128" });
export const payee = (who, bps) =>
  xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: nativeToScVal("address", { type: "symbol" }), val: addr(who) }),
    new xdr.ScMapEntry({ key: nativeToScVal("share_bps", { type: "symbol" }), val: u32(bps) }),
  ]);
export const json = (o) => JSON.stringify(o, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2);
export const XLM = 10_000_000n; // stroops per XLM
