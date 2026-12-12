// Test-only stand-in for @stellar/freighter-api: signs with testnet keys from
// ../scripts/.env (gitignored). Used by smoke.ts; never bundled into the app.
import { readFileSync } from "node:fs";
import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";

const env = Object.fromEntries(
  readFileSync(new URL("../../scripts/.env", import.meta.url), "utf8").split("\n")
    .filter((l) => l.includes("=")).map((l) => [l.split("=")[0], l.slice(l.indexOf("=") + 1).trim()]),
);
const keys = Object.values(env).map((s) => Keypair.fromSecret(s as string));
export const isConnected = async () => ({ isConnected: true });
export const requestAccess = async () => ({ address: keys[0].publicKey() });
export const getNetwork = async () => ({ network: "TESTNET", networkPassphrase: "Test SDF Network ; September 2015" });
export const signTransaction = async (xdr: string, opts: { networkPassphrase: string; address: string }) => {
  const kp = keys.find((k) => k.publicKey() === opts.address);
  if (!kp) return { signedTxXdr: "", signerAddress: "", error: { message: "no test key for " + opts.address } };
  const tx = TransactionBuilder.fromXDR(xdr, opts.networkPassphrase);
  tx.sign(kp);
  return { signedTxXdr: tx.toXDR(), signerAddress: kp.publicKey() };
};
