// Deploy OrbitEscrow to Stellar testnet and run a full escrow lifecycle.
// Reads testnet-only keys from the stellar-cli identity files (never prints secrets).
import { readFileSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import {
  rpc, Keypair, TransactionBuilder, Networks, Operation, Address,
  nativeToScVal, scValToNative, xdr, Contract,
} from "@stellar/stellar-sdk";

const RPC_URL = "https://soroban-testnet.stellar.org";
const PASSPHRASE = Networks.TESTNET;
const KEYS_DIR = new URL("../../keys/identity/", import.meta.url).pathname;
const WASM = new URL("../target/wasm32v1-none/release/orbit_escrow.wasm", import.meta.url).pathname;
const NATIVE_TOKEN = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

import { existsSync, chmodSync } from "node:fs";
function loadKey(name) {
  const file = `${KEYS_DIR}${name}.secret`;
  if (!existsSync(file)) {
    const kp = Keypair.random();
    writeFileSync(file, kp.secret(), { mode: 0o600 });
    chmodSync(file, 0o600);
    return kp;
  }
  return Keypair.fromSecret(readFileSync(file, "utf8").trim());
}

async function ensureFunded(kp) {
  try {
    await server.getAccount(kp.publicKey());
  } catch {
    const res = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
    if (!res.ok) throw new Error(`friendbot failed for ${kp.publicKey()}`);
    console.log("friendbot funded", kp.publicKey());
  }
}

const server = new rpc.Server(RPC_URL);
const payer = loadKey("orbit-payer");
const alice = loadKey("orbit-alice");
const bob = loadKey("orbit-bob");

async function submit(op, signer) {
  const account = await server.getAccount(signer.publicKey());
  let tx = new TransactionBuilder(account, { fee: "1000000", networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(120)
    .build();
  tx = await server.prepareTransaction(tx);
  tx.sign(signer);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`send failed: ${JSON.stringify(sent)}`);
  let result = await server.getTransaction(sent.hash);
  while (result.status === "NOT_FOUND") {
    await new Promise((r) => setTimeout(r, 2000));
    result = await server.getTransaction(sent.hash);
  }
  if (result.status !== "SUCCESS") throw new Error(`tx ${sent.hash} status ${result.status}`);
  return { hash: sent.hash, returnValue: result.returnValue };
}

await ensureFunded(payer);
await ensureFunded(alice);
await ensureFunded(bob);

// 1. Upload WASM
const wasm = readFileSync(WASM);
const wasmHash = createHash("sha256").update(wasm).digest();
console.log("uploading wasm", wasm.length, "bytes, hash", wasmHash.toString("hex"));
const upload = await submit(Operation.uploadContractWasm({ wasm }), payer);
console.log("upload tx", upload.hash);

// 2. Create contract instance
const salt = randomBytes(32);
const create = await submit(
  Operation.createCustomContract({
    address: new Address(payer.publicKey()),
    wasmHash,
    salt,
  }),
  payer,
);
const contractId = Address.fromScVal(create.returnValue).toString();
console.log("contract id", contractId, "deploy tx", create.hash);

const contract = new Contract(contractId);
const addr = (kp) => new Address(kp.publicKey()).toScVal();
const payee = (kp, bps) =>
  xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: nativeToScVal("address", { type: "symbol" }), val: addr(kp) }),
    new xdr.ScMapEntry({ key: nativeToScVal("share_bps", { type: "symbol" }), val: nativeToScVal(bps, { type: "u32" }) }),
  ]);

// 3. create escrow: Alice 70% / Bob 30%, deadline +1 day
const deadline = Math.floor(Date.now() / 1000) + 86_400;
const created = await submit(
  contract.call(
    "create",
    addr(payer),
    new Address(NATIVE_TOKEN).toScVal(),
    xdr.ScVal.scvVec([payee(alice, 7000), payee(bob, 3000)]),
    xdr.ScVal.scvVoid(), // arbiter: None
    nativeToScVal(deadline, { type: "u64" }),
  ),
  payer,
);
const escrowId = scValToNative(created.returnValue);
console.log("escrow id", escrowId.toString(), "create tx", created.hash);

// 4. fund 100 XLM (1_000_000_000 stroops)
const funded = await submit(
  contract.call("fund", nativeToScVal(escrowId, { type: "u64" }), nativeToScVal(1_000_000_000n, { type: "i128" })),
  payer,
);
console.log("fund tx", funded.hash);

// 5. release -> split payout
const released = await submit(
  contract.call("release", nativeToScVal(escrowId, { type: "u64" }), addr(payer)),
  payer,
);
console.log("release tx", released.hash);

// 6. read back state
const account = await server.getAccount(payer.publicKey());
const readTx = new TransactionBuilder(account, { fee: "100", networkPassphrase: PASSPHRASE })
  .addOperation(contract.call("get", nativeToScVal(escrowId, { type: "u64" })))
  .setTimeout(60)
  .build();
const sim = await server.simulateTransaction(readTx);
console.log("final escrow state:", JSON.stringify(scValToNative(sim.result.retval), (k, v) => (typeof v === "bigint" ? v.toString() : v), 2));

const record = {
  network: "testnet",
  contractId,
  wasmHash: wasmHash.toString("hex"),
  payer: payer.publicKey(),
  alice: alice.publicKey(),
  bob: bob.publicKey(),
  escrowId: escrowId.toString(),
  txs: { upload: upload.hash, deploy: create.hash, create: created.hash, fund: funded.hash, release: released.hash },
  explorer: `https://stellar.expert/explorer/testnet/contract/${contractId}`,
};
writeFileSync(new URL("../deployment.json", import.meta.url).pathname, JSON.stringify(record, null, 2));
console.log(JSON.stringify(record, null, 2));
