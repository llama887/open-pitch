// Bundles scripts/build-league.ts into public/source/build-league.mjs with the source hash baked in,
// so the standalone generator reports the same sourceHash as the published data.
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const league = JSON.parse(readFileSync("src/data/league.json", "utf8"));
await build({
  entryPoints: ["scripts/build-league.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node18",
  define: { __SOURCE_HASH__: JSON.stringify(league.sourceHash) },
  banner: { js: "// Open Pitch league generator. Usage: node build-league.mjs --out ./open-pitch-data" },
  outfile: "public/source/build-league.mjs",
});
console.log(`bundled build-league.mjs for source ${league.sourceHash}`);
