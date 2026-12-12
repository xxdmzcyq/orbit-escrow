// Upload + deploy OrbitEscrow v2 to Stellar testnet. Writes deployment.json
// (keeps the v1 record under "v1"). Keys: scripts/.env (gitignored).
import { readFileSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { Operation, Address } from "@stellar/stellar-sdk";
import { loadKey, ensureFunded, submit, json } from "./lib.mjs";

const WASM = new URL("../target/wasm32v1-none/release/orbit_escrow.wasm", import.meta.url).pathname;
const OUT = new URL("../deployment.json", import.meta.url).pathname;

const deployer = loadKey("deployer");
await ensureFunded(deployer);

const wasm = readFileSync(WASM);
const wasmHash = createHash("sha256").update(wasm).digest();
const upload = await submit(Operation.uploadContractWasm({ wasm }), deployer);
console.log("upload tx", upload.hash);

const create = await submit(
  Operation.createCustomContract({ address: new Address(deployer.publicKey()), wasmHash, salt: randomBytes(32) }),
  deployer,
);
const contractId = Address.fromScVal(create.returnValue).toString();
console.log("contract", contractId, "deploy tx", create.hash);

const prev = JSON.parse(readFileSync(OUT, "utf8"));
const v1 = prev.v1 ?? prev;
writeFileSync(OUT, json({
  network: "testnet",
  version: "v2",
  contractId,
  wasmHash: wasmHash.toString("hex"),
  deployer: deployer.publicKey(),
  txs: { upload: upload.hash, deploy: create.hash },
  explorer: `https://stellar.expert/explorer/testnet/contract/${contractId}`,
  v1,
}) + "\n");
