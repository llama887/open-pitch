import { readFileSync } from "node:fs";
import showcases from "./showcases/index.json";
import archive from "./benchmarks.json";
import { getComparison } from "./db";
import { importEvalJson } from "./importers";

// The 45 published series from Dec 11. Preserve IDs and times across empty-volume deployments.
// The benchmark archive contains aggregate results only.
export function restoreBenchmarks() {
  for (const series of archive) {
    if (getComparison(series.id)) continue;
    const { a, b, summary, conditions } = series;
    const options = { policyAName: a, policyBName: b, archive: series };
    if (summary) {
      importEvalJson({ summary }, options);
    } else {
      const sampled = Object.fromEntries(conditions!.map(([key, w, d, l, falls, floor]) => [
        key, { all: { episodes: Number(w) + Number(d) + Number(l), wins: w, draws: d,
          losses: l, falls_per_red_robot: falls, red_floor_share: floor } }
      ]));
      importEvalJson({ blue: b, checkpoints: { [a]: { modes: { sampled } } } }, options);
    }
  }

  // Fresh, independent exhibition series. Never attach them to December's rated results.
  for (const series of showcases) {
    if (getComparison(series.id)) continue;
    const replay = readFileSync(new URL(`./showcases/${series.id}.bin`, import.meta.url)).toString("base64");
    importEvalJson({ summary: series.summary, replay }, { archive: series, showcaseSeed: series.seed });
  }
}
