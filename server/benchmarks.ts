import archive from "./benchmarks.json";
import { getComparison } from "./db";
import { importEvalJson } from "./importers";

// The 45 published series from Dec 11. Preserve IDs and times across empty-volume deployments.
// Only aggregate results live in the repo. Uploading a checkpoint never creates a rated match.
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
}
