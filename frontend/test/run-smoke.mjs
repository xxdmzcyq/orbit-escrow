// Bundles smoke.ts with the Freighter mock and runs it against testnet.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
const out = new URL("./.smoke-build.mjs", import.meta.url).pathname;
await build({
  entryPoints: [new URL("./smoke.ts", import.meta.url).pathname],
  bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "warning",
  alias: { "@stellar/freighter-api": new URL("./freighter-mock.ts", import.meta.url).pathname },
  banner: { js: "import{createRequire}from'module';const require=createRequire(import.meta.url);" },
});
execFileSync("node", [out], { stdio: "inherit" });
