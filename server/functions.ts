import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { db, getPolicy, UPLOADS_DIR } from "./db";
import { getModalConfig, isModalConfigured, validateCheckpointOnModal } from "./modalClient";
import { ownerProof } from "./execution";
import type { PolicyRow } from "./types";

// Includes failed checks. Reserving before any network await makes the cap durable
// across restarts and simultaneous requests. Matches have their own approval and cap.
db.exec(`CREATE TABLE IF NOT EXISTS function_checks (
  policy TEXT PRIMARY KEY, started_at TEXT NOT NULL, operator INTEGER NOT NULL
)`);

function reserve(id: string, operator: boolean) {
  const limit = Number(process.env.OPEN_PITCH_FUNCTION_CHECKS ?? 12);
  if (!operator && (!Number.isSafeInteger(limit) || limit < 1 || limit > 64)) return false;
  const statement = operator
    ? "INSERT OR IGNORE INTO function_checks VALUES (?, ?, 1)"
    : `INSERT OR IGNORE INTO function_checks SELECT ?, ?, 0
       WHERE (SELECT COUNT(*) FROM function_checks WHERE operator=0) < ?`;
  return db.prepare(statement).run(id, new Date().toISOString(), ...(operator ? [] : [limit])).changes === 1 || operator;
}

async function check(row: PolicyRow, base: string, operator = false) {
  if (!isModalConfigured() || !reserve(row.id, operator)) return row;
  const result = await validateCheckpointOnModal({
    policy_id: row.id, track: row.track, policy_format: "python-wasi",
    download_url: base + "/api/policies/" + row.id + "/download",
    sha256: row.file_sha256!, control_arm: row.control_arm,
  });
  const report = result.report;
  const valid = result.ok && report?.ok === true && report.sha256 === row.file_sha256 &&
    report.frames === 3 && report.width === (row.track === "quadruped" ? 78 : 115) &&
    typeof report.runtime === "string" && report.runtime.startsWith("cpython-wasi-");
  const rejected = result.ok && report?.ok === false && report.sha256 === row.file_sha256;
  const status = valid ? "valid" : rejected ? "failed" : "pending";
  const message = valid ? "Passed three sandbox checks. Native matches require operator approval."
    : rejected ? String(report.message || "Invalid function").slice(0, 160)
    : "Saved for review. Sandbox check unavailable.";
  db.prepare(`UPDATE policies SET validation_status=?,validation_json=?,status=? WHERE id=?`)
    .run(status, JSON.stringify(valid ? {message, runtime:report.runtime, frames:3} : {message}),
         rejected ? "archived" : "active", row.id);
  return getPolicy(row.id)!;
}

export function registerFunctions(app: Hono, serialize: (row: PolicyRow) => object,
  admin: (req: Request) => boolean, baseUrl: (req: Request) => string) {
  app.post("/api/functions", bodyLimit({maxSize: 80 * 1024}), async c => {
    if (!c.req.header("content-type")?.toLowerCase().startsWith("application/json"))
      return c.json({error:"Send JSON containing track, name and source."},415);
    const body = await c.req.json<Record<string,unknown>>().catch(()=> null);
    if (!body || typeof body !== "object") return c.json({error:"Invalid JSON."},400);
    const track = body.track;
    if (track !== "puffer-grf" && track !== "quadruped") return c.json({error:"Choose a track."},400);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (name.length < 2 || name.length > 80) return c.json({error:"Enter a name between 2 and 80 characters."},400);
    if (typeof body.source !== "string" || !body.source.trim() || body.source.includes("\0")
        || Object.keys(body).some(key => !["source", "name", "track"].includes(key)))
      return c.json({error:"Send a single UTF-8 Python function."},400);
    const bytes = Buffer.from(body.source,"utf8");
    if (bytes.length > 32768) return c.json({error:"The Python file exceeds 32 KiB."},413);
    if (bytes.toString("utf8") !== body.source) return c.json({error:"Invalid UTF-8."},400);
    const digest = createHash("sha256").update(bytes).digest("hex");
    // Participant-controlled names and paths never reach an interpreter or shell.
    const old = db.prepare(`SELECT * FROM policies WHERE track=? AND policy_format='python-wasi'
      AND name=? AND file_sha256=? AND status='active' LIMIT 1`).get(track,name,digest) as PolicyRow | undefined;
    c.header("Cache-Control", "no-store");
    const secret = getModalConfig().secret;
    if (secret) c.header("Set-Cookie", `pitch_${digest}=${ownerProof(digest)}; HttpOnly; Secure; SameSite=Strict; Path=/api/; Max-Age=7200`);
    if (old) return c.json({policy:serialize(old),comparisons:[]});
    const count = db.prepare("SELECT COUNT(*) AS n FROM policies WHERE policy_format='python-wasi'").get();
    if (Number(count?.n) >= 1024) return c.json({error:"The submission queue is full. Contact the operator."},429);
    const id = "fn-" + randomUUID();
    mkdirSync(join(UPLOADS_DIR,id), {mode:0o700});
    writeFileSync(join(UPLOADS_DIR,id,"source.policy"), bytes, {mode:0o600,flag:"wx"});
    db.prepare(`INSERT INTO policies (id,track,name,kind,policy_format,control_arm,file_path,file_name,
      file_size,file_sha256,validation_status,validation_json,created_at)
      VALUES (?,?,?,'submission','python-wasi',?,?,'policy.py',?,?,'pending',?,?)`)
      .run(id,track,name,track === "quadruped" ? "velocity" : "simple115",
        id+"/source.policy",bytes.length,digest,JSON.stringify({message:"Saved for operator review. No sandbox check has run."}),new Date().toISOString());
    const policy = await check(getPolicy(id)!, baseUrl(c.req.raw));
    return c.json({policy:serialize(policy),comparisons:[]},201);
  });

  app.post("/api/functions/:id/check", async c => {
    if (!admin(c.req.raw)) return c.json({error:"Operator access required."},403);
    const row = getPolicy(c.req.param("id"));
    if (!row || row.status !== "active" || row.policy_format !== "python-wasi" || row.validation_status !== "pending")
      return c.json({error:"No pending function."},409);
    return c.json({policy:serialize(await check(row,baseUrl(c.req.raw),true))});
  });
}
