import { Networks } from "@stellar/stellar-sdk";

// OrbitEscrow v2 on Stellar testnet (see ../deployment.json)
export const CONTRACT_ID = "CD5UECDDT554RY5QY6JLKTZNZIQC4IIVEBHAFJ7FRGMSTRVVRAVVMZM3";
export const RPC_URL = "https://soroban-testnet.stellar.org";
export const PASSPHRASE = Networks.TESTNET;
/** Native XLM Stellar Asset Contract on testnet. */
export const XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
/** Any funded testnet account; used only as the source for read-only simulations. */
export const READ_SOURCE = "GAO4DL6VFD5L7MDF5GQ4F2CUCGVEBORDKAORKVXUEHQVLNR3AYRASLW7";
export const EXPLORER = "https://stellar.expert/explorer/testnet";
export const STROOPS = 10_000_000n;
