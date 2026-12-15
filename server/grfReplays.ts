import { gunzipSync, gzipSync } from "node:zlib";
import type { Hono } from "hono";
import { MAX_RAW_BYTES, decodeGrf, type GrfClip } from "../src/league/grf";
import { db } from "./db";

const MAX_CLIPS = 256;
const MAX_BYTES = 150_000;
const MAX_TOTAL = 24 * 1024 * 1024;

// Called in the match transaction. Only publish a canonical gzip stream of
// validated frames. Invalid optional recordings must not invalidate a score.
export function saveGrfReplay(id: string, encoded: unknown) {
  if (typeof encoded !== "string" || !encoded.length || encoded.length > 4 * MAX_BYTES / 3) return;
  let data: Buffer;
  let ticks: number;
  try {
    const raw = gunzipSync(Buffer.from(encoded, "base64"), { maxOutputLength: MAX_RAW_BYTES });
    ticks = decodeGrf(raw).frames.length - 1;
    data = gzipSync(raw);
  } catch {
    return;
  }
  const usage = db.prepare("SELECT count(*) AS count, total(length(data)) AS bytes FROM grf_replays").get()!;
  if (data.length > MAX_BYTES || Number(usage.count) >= MAX_CLIPS || Number(usage.bytes) + data.length > MAX_TOTAL) return;
  db.prepare("INSERT INTO grf_replays(match_id, data) VALUES (?, ?)").run(id, data);
  db.prepare("UPDATE matches SET replay_url = ?, ticks = ? WHERE id = ?")
    .run("/replays/?match=" + encodeURIComponent(id), ticks, id);
}

export function grfClips() {
  return db.prepare(`
    SELECT m.id, a.name AS attacker, b.name AS defender, m.policy_a_id AS attackerId,
           m.policy_b_id AS defenderId, m.condition, m.seed, c.rated, m.replay_url AS replayUrl, m.ticks
    FROM grf_replays r JOIN matches m ON m.id = r.match_id
    JOIN comparisons c ON c.id = m.comparison_id
    JOIN policies a ON a.id = m.policy_a_id JOIN policies b ON b.id = m.policy_b_id
    ORDER BY CASE WHEN m.id LIKE 'showcase-%' THEN m.created_at END ASC, m.created_at DESC, m.id
  `).all() as unknown as GrfClip[];
}

export function registerGrfReplays(app: Hono) {
  app.get("/api/replays/grf", (c) => c.json({ clips: grfClips() }));
  app.get("/api/replays/grf/:file", (c) => {
    const file = c.req.param("file");
    const row = file.endsWith(".bin") && db.prepare("SELECT data FROM grf_replays WHERE match_id = ?")
      .get(file.slice(0, -4));
    if (!row) return c.json({ error: "Replay not found" }, 404);
    return c.body(row.data as Uint8Array<ArrayBuffer>, 200, {
      "Content-Type": "application/octet-stream",
      "Content-Encoding": "gzip",
      "Cache-Control": "public, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    });
  });
}
