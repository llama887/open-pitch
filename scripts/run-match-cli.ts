// Standalone match runner, bundled to public/source/run-match.mjs so anyone can
// reproduce a rated match outside the browser with nothing but Node:
//
//   node run-match.mjs <board> <red> <cyan> <seed> [--json]
//   node run-match.mjs pufferfootball-11v11 zonal-v2 striker 1234
//
// board: pufferfootball-11v11 (the only format)
// red/cyan: random swarm striker keeper-striker wall bully counter zonal zonal-v2

import { BOTS, BOT_BY_ID } from "../src/sim/bots";
import type { Mode, Track } from "../src/sim/env";
import { runMatch } from "../src/sim/match";

const args = process.argv.slice(2).filter((a: string) => !a.startsWith("--"));
const flags = new Set(process.argv.slice(2).filter((a: string) => a.startsWith("--")));
const [board, red, cyan, seedArg] = args;
const m = /^(pufferfootball)-(11v11)$/.exec(board ?? "");
if (!m || !BOT_BY_ID[red] || !BOT_BY_ID[cyan] || !/^\d+$/.test(seedArg ?? "")) {
  console.error("usage: node run-match.mjs <board> <red> <cyan> <seed> [--json]");
  console.error("boards: pufferfootball-11v11");
  console.error("bots:   " + BOTS.map((b) => b.id).join(" "));
  process.exit(2);
}
const track = m![1] as Track;
const mode = m![2] as Mode;
const seed = Number(seedArg) >>> 0;
const res = runMatch({ track, mode, a: red, b: cyan, seed });

if (flags.has("--json")) {
  console.log(JSON.stringify({ board, red, cyan, seed, ...res }));
} else {
  const clock = (t: number) => `${Math.floor((t * 0.05) / 60)}:${String(Math.floor(t * 0.05) % 60).padStart(2, "0")}`;
  const A = BOT_BY_ID[red].name;
  const B = BOT_BY_ID[cyan].name;
  console.log(`${A} ${res.score[0]}–${res.score[1]} ${B}  (${board}, seed ${seed}, ${res.steps} ticks${res.steps >= 3000 ? ", decided on time" : ""})`);
  for (const e of res.events) {
    const side = e.slot === 0 ? `red (${A})` : `cyan (${B})`;
    console.log(`  ${clock(e.t)}  goal  ${side}`);
  }
}
