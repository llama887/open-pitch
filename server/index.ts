import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { DATA_DIR, db, getComparison, getComparisons, getPolicies, getPolicy, PROJECT_ROOT, seedInitialData, UPLOADS_DIR } from "./db";
import { importEvalJson } from "./importers";
import { checkModalHealth, dispatchToModal, getModalConfig, isModalConfigured, pollModalCallStatus, validateCheckpointOnModal } from "./modalClient";
import { canRunLocallyOcean, runLocalOceanComparison } from "./oceanRunner";
import { computeHeadToHead, computeLeaderboard } from "./ratings";
import { startSimulatedModalJob } from "./simEvaluator";
import { TRACK_META, type ComparisonRow, type PolicyFormat, type PolicyRow, type TrackId } from "./types";

import { restoreBenchmarks } from "./benchmarks";
import { approvedPolicy, canRun, nativeError, oceanWorker, ownerProof, verifyNativeResult } from "./execution";

seedInitialData();
restoreBenchmarks();

const app = new Hono();
const DIST_DIR = resolve(PROJECT_ROOT, "dist");

app.use("/api/*", cors());

const VALID_TRACKS = new Set<TrackId>(["puffer-grf", "puffer-ocean", "quadruped"]);

function isTrack(x: string): x is TrackId {
  return VALID_TRACKS.has(x as TrackId);
}

function slugify(str: string): string {
  return (
    str
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 42) || "team"
  );
}

function inferPolicyFormat(track: TrackId, fileName?: string | null, explicit?: string | null): PolicyFormat {
  if (explicit && ["grf-pt", "ocean-house", "ocean-js", "ocean-onnx", "ocean-bin", "quad-pt", "builtin-bot"].includes(explicit)) {
    return explicit as PolicyFormat;
  }
  const ext = fileName ? extname(fileName).toLowerCase() : "";
  if (track === "quadruped") return "quad-pt";
  if (track === "puffer-grf") return "grf-pt";
  if (ext === ".js" || ext === ".mjs") return "ocean-js";
  if (ext === ".onnx") return "ocean-onnx";
  return "ocean-bin";
}

function getPublicBaseUrl(req: Request): string {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, "");
  if (process.env.RAILWAY_PUBLIC_DOMAIN) return `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`;
  const proto = req.headers.get("x-forwarded-proto") || "http";
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || `localhost:${process.env.PORT || 3000}`;
  return `${proto}://${host}`;
}

function policyDownloadUrl(policy: PolicyRow, publicBase: string): string | null {
  if (policy.external_url) return null;
  if (policy.file_path) return `${publicBase}/api/policies/${encodeURIComponent(policy.id)}/download`;
  return null;
}

function checkAdmin(req: Request): boolean {
  const adminKey = process.env.ADMIN_KEY;
  if (!adminKey) return !process.env.RAILWAY_ENVIRONMENT;
  const provided = req.headers.get("x-admin-key") || "";
  return provided === adminKey;
}

function serializePolicy(p: PolicyRow, req?: Request) {
  let authors: string[] = [];
  let validation: any = null;
  try {
    authors = JSON.parse(p.authors);
  } catch {
    authors = [];
  }
  try {
    validation = p.validation_json ? JSON.parse(p.validation_json) : null;
  } catch {
    validation = null;
  }
  return {
    id: p.id,
    track: p.track,
    name: p.name,
    authors,
    description: p.description,
    repoUrl: p.repo_url,
    kind: p.kind,
    policyFormat: p.policy_format,
    controlArm: p.control_arm,
    fileName: p.file_name,
    fileSize: p.file_size,
    fileSha256: p.file_sha256,
    externalUrl: p.external_url,
    hasFile: Boolean(p.file_path),
    canRun: req ? canRun(p,req) : false,
    validationStatus: p.validation_status,
    validation,
    status: p.status,
    createdAt: p.created_at,
  };
}

function serializeComparison(c: ComparisonRow, policyNames?: Map<string, string>) {
  let config: any = null;
  let details: any = null;
  try {
    config = c.config_json ? JSON.parse(c.config_json) : null;
  } catch {}
  try {
    details = c.details_json ? JSON.parse(c.details_json) : null;
  } catch {}
  return {
    id: c.id,
    batchId: c.batch_id,
    track: c.track,
    policyAId: c.policy_a_id,
    policyBId: c.policy_b_id,
    policyAName: policyNames?.get(c.policy_a_id) ?? c.policy_a_id,
    policyBName: policyNames?.get(c.policy_b_id) ?? c.policy_b_id,
    runner: c.runner,
    status: c.status,
    modalCallId: c.modal_call_id,
    episodes: c.episodes,
    seed: c.seed,
    swapSides: Boolean(c.swap_sides),
    config,
    winsA: c.wins_a,
    draws: c.draws,
    winsB: c.wins_b,
    goalsA: c.goals_a,
    goalsB: c.goals_b,
    scoreA: c.score_a,
    details,
    logs: c.logs,
    error: c.error,
    rated: Boolean(c.rated),
    createdAt: c.created_at,
    startedAt: c.started_at,
    completedAt: c.completed_at,
  };
}

function persistComparisonCompletion(
  comp: ComparisonRow,
  result: {
    winsA: number;
    draws: number;
    winsB: number;
    goalsA?: number;
    goalsB?: number;
    scoreA: number;
    episodes: number;
    details?: any;
    logs?: string;
    matches?: Array<{
      seed?: number | null;
      condition?: string | null;
      sideA?: "red" | "blue";
      goalsA: number;
      goalsB: number;
      scoreA: number;
      weight?: number;
      ticks?: number | null;
      replayUrl?: string | null;
    }>;
  },
) {
  if (comp.status !== "running") return;
  if (["modal-grf","isaac-lab"].includes(comp.runner) && !comp.modal_call_id?.startsWith("sim-"))
    verifyNativeResult(comp, result);
  const now = new Date().toISOString();
  db.exec("BEGIN");
  try {
    db.prepare(`
      UPDATE comparisons
      SET status = 'completed',
          wins_a = ?, draws = ?, wins_b = ?,
          goals_a = ?, goals_b = ?, score_a = ?,
          episodes = ?, details_json = ?, logs = COALESCE(?, logs),
          error = NULL, completed_at = ?
      WHERE id = ?
    `).run(
      result.winsA,
      result.draws,
      result.winsB,
      result.goalsA ?? result.winsA,
      result.goalsB ?? result.winsB,
      result.scoreA,
      result.episodes,
      result.details ? JSON.stringify(result.details) : null,
      result.logs ?? null,
      now,
      comp.id,
    );

    if (comp.rated) {
      db.prepare("DELETE FROM matches WHERE comparison_id = ?").run(comp.id);
      const insertMatch = db.prepare(`
        INSERT INTO matches (
          id, comparison_id, track, policy_a_id, policy_b_id, seed, condition,
          goals_a, goals_b, score_a, weight, ticks, replay_url, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      if (result.matches && result.matches.length > 0) {
        result.matches.forEach((m, idx) => {
          const aIsRed = (m.sideA ?? "red") === "red";
          const redId = aIsRed ? comp.policy_a_id : comp.policy_b_id;
          const blueId = aIsRed ? comp.policy_b_id : comp.policy_a_id;
          const ga = aIsRed ? m.goalsA : m.goalsB;
          const gb = aIsRed ? m.goalsB : m.goalsA;
          const scoreRed = aIsRed ? m.scoreA : +(1 - m.scoreA).toFixed(4);
          insertMatch.run(
            `${comp.id}-m${idx}`,
            comp.id,
            comp.track,
            redId,
            blueId,
            m.seed ?? null,
            m.condition ?? null,
            ga,
            gb,
            scoreRed,
            Math.max(1, m.weight ?? 1),
            m.ticks ?? null,
            m.replayUrl ?? null,
            now,
          );
        });
      } else {
        insertMatch.run(
          `${comp.id}-agg`,
          comp.id,
          comp.track,
          comp.policy_a_id,
          comp.policy_b_id,
          comp.seed,
          comp.track,
          result.goalsA ?? result.winsA,
          result.goalsB ?? result.winsB,
          result.scoreA,
          Math.max(1, result.episodes),
          null,
          null,
          now,
        );
      }
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

async function launchComparisonJob(opts: {
  req: Request;
  track: TrackId;
  policyA: PolicyRow;
  policyB: PolicyRow;
  episodes: number;
  seed: number;
  swapSides: boolean;
  conditions: string[];
  batchId?: string | null;
  rated?: boolean;
  native?: boolean;
}): Promise<ComparisonRow> {
  const { req, track, policyA, policyB, episodes, seed, swapSides, conditions, batchId = null, rated = true } = opts;
  const id = `cmp-${randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();

  const localOcean = canRunLocallyOcean(policyA, policyB);
  const runner: ComparisonRow["runner"] = opts.native && track === "quadruped" ? "isaac-lab" : localOcean
    ? "local-ocean"
    : track === "puffer-grf"
      ? "modal-grf"
      : track === "quadruped"
        ? "modal-quadruped"
        : "modal-ocean";

  db.prepare(`
    INSERT INTO comparisons (
      id, batch_id, track, policy_a_id, policy_b_id, runner, status,
      episodes, seed, swap_sides, config_json, rated, created_at, started_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    batchId,
    track,
    policyA.id,
    policyB.id,
    runner,
    episodes,
    seed,
    swapSides ? 1 : 0,
    JSON.stringify({ conditions }),
    rated ? 1 : 0,
    now,
    now,
  );

  const comp = getComparison(id)!;

  if (localOcean) {
    try {
      const res = oceanWorker<ReturnType<typeof runLocalOceanComparison>>(
        { policyA, policyB, episodes, seed, swapSides },
        [policyA, policyB].flatMap(p=>p.file_path ? [p.file_path] : []),
      );
      persistComparisonCompletion(comp, {
        winsA: res.winsA,
        draws: res.draws,
        winsB: res.winsB,
        goalsA: res.goalsA,
        goalsB: res.goalsB,
        scoreA: res.scoreA,
        episodes: res.episodes,
        details: { runner: "local-ocean", matches: res.matches.slice(0, 40) },
        logs: `Ran ${res.episodes} deterministic 11v11 Ocean matches (${res.winsA}W-${res.draws}D-${res.winsB}L, goals ${res.goalsA}-${res.goalsB}).`,
        matches: res.matches.map((m) => ({
          seed: m.seed,
          condition: "11v11",
          sideA: m.sideA,
          goalsA: m.goalsA,
          goalsB: m.goalsB,
          scoreA: m.scoreA,
          weight: 1,
          ticks: m.ticks,
          replayUrl: m.replayUrl,
        })),
      });
    } catch (err) {
      db.prepare("UPDATE comparisons SET status = 'failed', error = ?, completed_at = ? WHERE id = ?").run(
        err instanceof Error ? err.message : String(err),
        new Date().toISOString(),
        id,
      );
    }
    return getComparison(id)!;
  }

  if (runner === "isaac-lab") {
    db.prepare("UPDATE comparisons SET status='queued',logs=? WHERE id=?").run(
      "Waiting for an operator to start the Isaac Lab worker.", id);
    return getComparison(id)!;
  }

  // Preview is an explicit choice. A native request never falls back to generated results.
  if (!opts.native) {
    const simCallId = `sim-${randomUUID().slice(0, 10)}`;
    db.prepare("UPDATE comparisons SET status = 'running', rated = 0, modal_call_id = ?, logs = ? WHERE id = ?").run(
      simCallId,
      `Queued on preview runner (${runner}, unrated) · call ${simCallId}`,
      id,
    );
    const freshComp = getComparison(id)!;
    startSimulatedModalJob({
      comp: freshComp,
      policyA,
      policyB,
      conditions,
      callbacks: {
        onProgress: (logs) => {
          db.prepare("UPDATE comparisons SET logs = ? WHERE id = ?").run(logs, id);
        },
        onComplete: (result) => {
          const latest = getComparison(id);
          if (latest) persistComparisonCompletion(latest, result);
        },
      },
    });
    return getComparison(id)!;
  }

  const publicBase = getPublicBaseUrl(req);
  const modalPayload = {
    job_id: id,
    track,
    episodes,
    seed,
    swap_sides: swapSides,
    conditions,
    callback_url: `${publicBase}/api/webhooks/modal`,
    policy_a: {
      id: policyA.id,
      name: policyA.name,
      kind: policyA.kind,
      policy_format: policyA.policy_format,
      control_arm: policyA.control_arm,
      sha256: policyA.file_sha256,
      download_url: policyDownloadUrl(policyA, publicBase),
    },
    policy_b: {
      id: policyB.id,
      name: policyB.name,
      kind: policyB.kind,
      policy_format: policyB.policy_format,
      control_arm: policyB.control_arm,
      sha256: policyB.file_sha256,
      download_url: policyDownloadUrl(policyB, publicBase),
    },
  };

  const dispatched = await dispatchToModal(modalPayload);
  if (dispatched.ok) {
    db.prepare("UPDATE comparisons SET modal_call_id = ?, logs = CASE WHEN status = 'running' THEN ? ELSE logs END WHERE id = ?").run(
      dispatched.modalCallId ?? null,
      `Dispatched to Modal (${runner})${dispatched.modalCallId ? ` · call ${dispatched.modalCallId}` : ""}`,
      id,
    );
  } else {
    db.prepare("UPDATE comparisons SET status = 'failed', error = ?, completed_at = ? WHERE id = ?").run(
      dispatched.error || "Failed to dispatch to Modal",
      new Date().toISOString(),
      id,
    );
  }
  return getComparison(id)!;
}

// ---------------- API ROUTES ----------------

let healthCache: { until: number; promise: ReturnType<typeof checkModalHealth> } | undefined;
function modalHealth() {
  if (!healthCache || healthCache.until < Date.now()) {
    healthCache = { until:Date.now()+60000, promise:checkModalHealth() };
  }
  return healthCache.promise;
}

app.get("/api/health", async (c) => {
  const modal = isModalConfigured()
    ? { ...(await modalHealth()), mode: "live" as const }
    : {
        configured: false,
        reachable: false,
        mode: "simulated" as const,
        status: { app: "open-pitch-blackbox-sim", workers: ["sim-modal-grf", "sim-modal-quadruped", "local-ocean"] },
      };
  const policyCount = (db.prepare("SELECT COUNT(*) as c FROM policies WHERE status = 'active'").get() as { c: number }).c;
  const compCount = (db.prepare("SELECT COUNT(*) as c FROM comparisons").get() as { c: number }).c;
  const matchCount = (db.prepare("SELECT COUNT(*) as c FROM matches").get() as { c: number }).c;
  return c.json({
    ok: true,
    service: "open-pitch-competition",
    railway: Boolean(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PUBLIC_DOMAIN),
    modal,
    counts: { policies: policyCount, comparisons: compCount, matches: matchCount },
    time: new Date().toISOString(),
  });
});

app.get("/api/tracks", (c) => {
  const tracks = (Object.keys(TRACK_META) as TrackId[]).map((id) => {
    const policies = (db.prepare("SELECT COUNT(*) as c FROM policies WHERE track = ? AND status = 'active'").get(id) as { c: number }).c;
    const submissions = (
      db.prepare("SELECT COUNT(*) as c FROM policies WHERE track = ? AND status = 'active' AND kind = 'submission'").get(id) as { c: number }
    ).c;
    const comparisons = (db.prepare("SELECT COUNT(*) as c FROM comparisons WHERE track = ?").get(id) as { c: number }).c;
    const matches = (db.prepare("SELECT COALESCE(SUM(weight), 0) as c FROM matches WHERE track = ?").get(id) as { c: number }).c;
    return { ...TRACK_META[id], counts: { policies, submissions, comparisons, episodes: matches } };
  });
  return c.json({ tracks });
});

app.get("/api/policies", (c) => {
  const track = c.req.query("track");
  if (track && !isTrack(track)) return c.json({ error: `Unknown track: ${track}` }, 400);
  const rows = getPolicies(track);
  return c.json({ policies: rows.map(p => serializePolicy(p,c.req.raw)) });
});

app.get("/api/policies/:id", (c) => {
  const row = getPolicy(c.req.param("id"));
  if (!row) return c.json({ error: "Policy not found" }, 404);
  return c.json({ policy: serializePolicy(row) });
});

app.get("/api/policies/:id/download", (c) => {
  const secret = getModalConfig().secret;
  if (!secret || c.req.header("x-open-pitch-secret") !== secret) return c.json({error:"Private artifact"}, 403);
  const row = getPolicy(c.req.param("id"));
  if (!row || !row.file_path) return c.json({ error: "Policy checkpoint file not found" }, 404);
  const abs = resolve(UPLOADS_DIR, row.file_path);
  if (!abs.startsWith(UPLOADS_DIR) || !existsSync(abs)) {
    return c.json({ error: "File missing on disk" }, 404);
  }
  const st = statSync(abs);
  const stream = createReadStream(abs);
  return new Response(stream as any, {
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(st.size),
      "content-disposition": `attachment; filename="${(row.file_name || `${row.id}.bin`).replace(/"/g, "")}"`,
    },
  });
});

app.post("/api/policies", async (c) => {
  const contentType = c.req.header("content-type") || "";
  let trackRaw = "";
  let name = "";
  let authorsRaw = "";
  let email: string | null = null;
  let description: string | null = null;
  let repoUrl: string | null = null;
  let controlArm: string | null = null;
  let policyFormatExplicit: string | null = null;
  let externalUrl: string | null = null;
  let autoEval = false;
  let uploadedFile: File | null = null;

  if (contentType.includes("multipart/form-data")) {
    const body = await c.req.parseBody();
    trackRaw = String(body.track || "").trim();
    name = String(body.name || "").trim();
    authorsRaw = String(body.authors || "").trim();
    email = body.email ? String(body.email).trim() : null;
    description = body.description ? String(body.description).trim() : null;
    repoUrl = body.repoUrl || body.repo_url ? String(body.repoUrl || body.repo_url).trim() : null;
    controlArm = body.controlArm || body.control_arm ? String(body.controlArm || body.control_arm).trim() : null;
    policyFormatExplicit = body.policyFormat || body.policy_format ? String(body.policyFormat || body.policy_format).trim() : null;
    externalUrl = body.externalUrl || body.external_url ? String(body.externalUrl || body.external_url).trim() : null;
    autoEval = String(body.autoEval || body.auto_eval || "").toLowerCase() === "true" || body.autoEval === "1";
    const maybeFile = body.file || body.checkpoint;
    if (maybeFile && typeof maybeFile === "object" && "arrayBuffer" in maybeFile) {
      uploadedFile = maybeFile as File;
    }
  } else {
    const body: Record<string, any> = await c.req.json<Record<string, any>>().catch(() => ({}));
    trackRaw = String(body.track || "").trim();
    name = String(body.name || "").trim();
    authorsRaw = Array.isArray(body.authors) ? body.authors.join(", ") : String(body.authors || "").trim();
    email = body.email ? String(body.email).trim() : null;
    description = body.description ? String(body.description).trim() : null;
    repoUrl = body.repoUrl || body.repo_url ? String(body.repoUrl || body.repo_url).trim() : null;
    controlArm = body.controlArm || body.control_arm ? String(body.controlArm || body.control_arm).trim() : null;
    policyFormatExplicit = body.policyFormat || body.policy_format ? String(body.policyFormat || body.policy_format).trim() : null;
    externalUrl = body.externalUrl || body.external_url ? String(body.externalUrl || body.external_url).trim() : null;
    autoEval = Boolean(body.autoEval || body.auto_eval);
  }

  if (!isTrack(trackRaw)) {
    return c.json({ error: "track must be one of: puffer-grf, puffer-ocean, quadruped" }, 400);
  }
  if (!name || name.length < 2 || name.length > 80) {
    return c.json({ error: "Team / policy name must be 2–80 characters" }, 400);
  }
  if (uploadedFile && externalUrl) return c.json({error:"Provide one source"},400);
  if (uploadedFile && !uploadedFile.size) return c.json({error:"Empty checkpoint"},400);
  if (!uploadedFile && !externalUrl) {
    return c.json({ error: "Provide either a policy checkpoint file upload or a direct checkpoint URL" }, 400);
  }
  if (externalUrl && !/^https?:\/\//i.test(externalUrl)) {
    return c.json({ error: "externalUrl must start with http:// or https://" }, 400);
  }

  const authors = authorsRaw
    ? authorsRaw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : ["Anonymous"];

  let id = `${slugify(name)}-${randomUUID().slice(0, 6)}`;
  const now = new Date().toISOString();
  let relFilePath: string | null = null;
  let fileName: string | null = null;
  let fileSize: number | null = null;
  let fileSha256: string | null = null;

  let linked: PolicyRow | undefined;
  if (uploadedFile && uploadedFile.size > 0) {
    if (uploadedFile.size > 250 * 1024 * 1024) {
      return c.json({ error: "File too large (max 250 MB upload; use external URL for larger artifacts)" }, 413);
    }
    const safeName = (uploadedFile.name || "policy.bin").replace(/[^a-zA-Z0-9._-]/g, "_");
    if (!TRACK_META[trackRaw].acceptedExts.includes(extname(safeName).toLowerCase()))
      return c.json({error:"Unsupported file type for this track"},400);
    const buf = Buffer.from(await uploadedFile.arrayBuffer());
    fileSha256 = createHash("sha256").update(buf).digest("hex");
    const approved = approvedPolicy(fileSha256);
    if (approved) {
      if (approved.track !== trackRaw) return c.json({error:"Checkpoint belongs to a different track"},400);
      linked = approved;
      id = approved.id;
      controlArm = approved.track === "quadruped" ? "velocity" : "entity";
      c.header("Set-Cookie", `pitch_${fileSha256}=${ownerProof(fileSha256)}; HttpOnly; Secure; SameSite=Strict; Path=/api/; Max-Age=7200`);
      if (approved.file_sha256 === fileSha256 && approved.file_path && existsSync(join(UPLOADS_DIR,approved.file_path))
          && ["valid","pending"].includes(approved.validation_status))
        return c.json({policy:serializePolicy(approved), comparisons:[]});
    }
    const policyDir = join(UPLOADS_DIR, id);
    mkdirSync(policyDir, { recursive: true });
    const absPath = join(policyDir, safeName);
    writeFileSync(absPath, buf);
    relFilePath = `${id}/${safeName}`;
    fileName = safeName;
    fileSize = buf.length;
  }

  const policyFormat = inferPolicyFormat(trackRaw, fileName || externalUrl);
  if (policyFormatExplicit && policyFormat !== policyFormatExplicit)
    return c.json({ error: "Format must match the track and file type" }, 400);
  let validationStatus: PolicyRow["validation_status"] = "pending";
  let validationObj: any = { message: "Queued for validation" };

  // Local immediate validation for Ocean JS policies
  if (policyFormat === "ocean-js" && relFilePath) {
    try {
      validationObj = oceanWorker({check:join(UPLOADS_DIR, relFilePath)},[relFilePath]);
      validationStatus = "valid";
    } catch (err) {
      validationStatus = "failed";
      validationObj = { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  if (linked) {
    db.prepare(`UPDATE policies SET file_path=?, file_name=?, file_size=?, file_sha256=?, control_arm=?,
        validation_status='pending',validation_json=NULL WHERE id=?`).run(relFilePath,fileName,fileSize,fileSha256,controlArm,id);
  } else db.prepare(`
    INSERT INTO policies (
      id, track, name, authors, email, description, repo_url, kind, policy_format,
      control_arm, file_path, file_name, file_size, file_sha256, external_url,
      validation_status, validation_json, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'submission', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
  `).run(
    id,
    trackRaw,
    name,
    JSON.stringify(authors),
    email,
    description,
    repoUrl,
    policyFormat,
    controlArm,
    relFilePath,
    fileName,
    fileSize,
    fileSha256,
    externalUrl,
    validationStatus,
    JSON.stringify(validationObj),
    now,
  );

  let policy = getPolicy(id)!;

  if (validationStatus === "pending") {
    const dlUrl = policyDownloadUrl(policy, getPublicBaseUrl(c.req.raw));
    if (linked && dlUrl && fileSha256) {
      const val = await validateCheckpointOnModal({
        policy_id: id, track: trackRaw, policy_format: policyFormat, download_url: dlUrl,
        sha256: fileSha256, control_arm: controlArm,
      });
      const ok = val.ok && val.report?.ok && val.report.sha256 === fileSha256;
      db.prepare("UPDATE policies SET validation_status = ?, validation_json = ? WHERE id = ?").run(
        ok ? "valid" : "failed",
        JSON.stringify(val.report || {ok:false,message:val.error || "Validation unavailable"}), id);
    } else {
      db.prepare("UPDATE policies SET validation_json = ? WHERE id=?").run(
        JSON.stringify({message:"Saved for review. Weight validation and native runs require operator approval."}), id);
    }
    policy = getPolicy(id)!;
  }

  // Optional auto-placement matches against baselines
  const spawnedComparisons: ComparisonRow[] = [];
  if (autoEval && policy.validation_status === "valid" && policy.policy_format === "ocean-js") {
    const batchId = `placement-${id}`;
    const baselines = getPolicies(trackRaw).filter((p) => p.kind === "baseline" && p.id !== id);
    const targets = baselines.filter((b) => ["zonal-v2", "striker", "keeper-striker", "bully"].includes(b.id));

    for (const opp of targets) {
      const cmp = await launchComparisonJob({
        req: c.req.raw,
        track: trackRaw,
        policyA: policy,
        policyB: opp,
        episodes: trackRaw === "puffer-ocean" ? 12 : TRACK_META[trackRaw].defaultEpisodes,
        seed: 2026,
        swapSides: true,
        conditions: TRACK_META[trackRaw].defaultConditions,
        batchId,
        rated: true,
      });
      spawnedComparisons.push(cmp);
    }
  }

  return c.json(
    {
      policy: serializePolicy(policy),
      comparisons: spawnedComparisons.map((cm) => serializeComparison(cm)),
    },
    201,
  );
});

app.delete("/api/policies/:id", (c) => {
  if (!checkAdmin(c.req.raw)) return c.json({ error: "Admin key required" }, 403);
  const id = c.req.param("id");
  const p = getPolicy(id);
  if (!p) return c.json({ error: "Policy not found" }, 404);
  if (p.kind === "baseline") return c.json({ error: "Cannot delete built-in baseline policy" }, 400);
  db.prepare("UPDATE policies SET status = 'archived' WHERE id = ?").run(id);
  return c.json({ ok: true, id });
});

app.get("/api/leaderboard", (c) => {
  const track = c.req.query("track") || "puffer-ocean";
  if (!isTrack(track)) return c.json({ error: `Unknown track: ${track}` }, 400);
  return c.json(computeLeaderboard(track));
});

app.get("/api/compare/head-to-head", (c) => {
  const track = c.req.query("track") || "puffer-ocean";
  const a = c.req.query("a") || "";
  const b = c.req.query("b") || "";
  if (!isTrack(track)) return c.json({ error: `Unknown track: ${track}` }, 400);
  if (!a || !b) return c.json({ error: "Query parameters a and b are required" }, 400);
  return c.json(computeHeadToHead(track, a, b));
});

app.get("/api/comparisons", async (c) => {
  const track = c.req.query("track");
  if (track && !isTrack(track)) return c.json({ error: `Unknown track: ${track}` }, 400);
  const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") || 60)));
  const rows = getComparisons(track, limit);

  // Opportunistically poll any running live Modal jobs (skip local simulated jobs prefixed with sim-)
  for (const row of rows) {
    if (row.status === "running" && row.modal_call_id && !row.modal_call_id.startsWith("sim-")) {
      const polled = await pollModalCallStatus(row.modal_call_id);
      if (polled.ok && polled.status === "completed" && polled.result) {
        try { persistComparisonCompletion(getComparison(row.id)!, polled.result); }
        catch { db.prepare("UPDATE comparisons SET status='failed', error='Invalid execution evidence' WHERE id=? AND status='running'").run(row.id); }
      } else if (polled.ok && polled.status === "failed" && getComparison(row.id)?.status === "running") {
        db.prepare("UPDATE comparisons SET status = 'failed', error = ?, completed_at = ? WHERE id = ?").run(
          polled.error || "Modal job failed",
          new Date().toISOString(),
          row.id,
        );
      }
    }
  }

  const fresh = getComparisons(track, limit);
  const policies = getPolicies(track);
  const nameMap = new Map(policies.map((p) => [p.id, p.name]));
  return c.json({ comparisons: fresh.map((r) => serializeComparison(r, nameMap)) });
});

app.post("/api/comparisons", async (c) => {
  const body: Record<string, any> = await c.req.json<Record<string, any>>().catch(() => ({}));
  const track = String(body.track || "");
  if (!isTrack(track)) return c.json({ error: "track must be puffer-grf, puffer-ocean, or quadruped" }, 400);

  const mode = String(body.mode || "pair"); // "pair" | "vs-field" | "round-robin"
  const episodes = Math.max(2, Math.min(1024, Number(body.episodes || TRACK_META[track].defaultEpisodes)));
  const seed = Number.isFinite(Number(body.seed)) ? Number(body.seed) : Math.floor(Math.random() * 1_000_000);
  const swapSides = body.swapSides !== false;
  const native = body.execution === "native" && track !== "puffer-ocean";
  const rated = track === "puffer-ocean" && body.rated === true;
  if (track !== "puffer-ocean" && !native && body.execution !== "preview")
    return c.json({ error: "Choose native or preview execution explicitly." },400);
  if (!Number.isSafeInteger(episodes) || !Number.isSafeInteger(seed) || seed < 0 || seed > 2147480000)
    return c.json({error:"Invalid episode count or seed"},400);
  const conditions: string[] = Array.isArray(body.conditions) && body.conditions.length
    ? body.conditions.map(String)
    : TRACK_META[track].defaultConditions;

  const pairs: [PolicyRow, PolicyRow][] = [];
  if (mode === "pair") {
    const pa = getPolicy(String(body.policyAId || body.policy_a_id || ""));
    const pb = getPolicy(String(body.policyBId || body.policy_b_id || ""));
    if (!pa || !pb) return c.json({ error: "Both policyAId and policyBId must be valid policy IDs" }, 400);
    if (pa.id === pb.id) return c.json({ error: "Select two different policies to compare" }, 400);
    if (pa.track !== track || pb.track !== track) return c.json({ error: "Both policies must belong to the selected track" }, 400);
    pairs.push([pa, pb]);
  } else if (mode === "vs-field") {
    const pa = getPolicy(String(body.policyAId || body.policy_a_id || ""));
    if (!pa || pa.track !== track) return c.json({ error: "Valid policyAId required for vs-field mode" }, 400);
    const opponentIds: string[] = Array.isArray(body.opponentIds) ? body.opponentIds : [];
    const pool = opponentIds.length
      ? opponentIds.map((id) => getPolicy(id)).filter((p): p is PolicyRow => Boolean(p && p.track === track && p.id !== pa.id))
      : getPolicies(track).filter((p) => p.id !== pa.id);
    if (!pool.length) return c.json({ error: "No opponent policies available in this track" }, 400);
    for (const opp of pool.slice(0, 12)) pairs.push([pa, opp]);
  } else if (mode === "round-robin") {
    const ids: string[] = Array.isArray(body.policyIds) ? body.policyIds : [];
    const chosen = ids
      .map((id) => getPolicy(id))
      .filter((p): p is PolicyRow => Boolean(p && p.track === track));
    if (chosen.length < 2) return c.json({ error: "Select at least 2 policies for a round-robin comparison" }, 400);
    if (chosen.length > 8) return c.json({ error: "Round-robin supports up to 8 policies per batch (28 pairs)" }, 400);
    for (let i = 0; i < chosen.length; i++) {
      for (let j = i + 1; j < chosen.length; j++) {
        pairs.push([chosen[i], chosen[j]]);
      }
    }
  } else {
    return c.json({ error: `Unknown comparison mode: ${mode}` }, 400);
  }

  if (conditions.length > 8 || conditions.some(c => c.length > 60)) return c.json({error:"Invalid conditions"},400);
  if (native) {
    if (mode !== "pair") return c.json({error:"Native runs require a single pair."},400);
    const error = nativeError(c.req.raw,pairs[0][0],pairs[0][1],episodes,conditions,swapSides);
    if (error) return c.json({error},403);
  }
  const batchId = pairs.length > 1 ? `batch-${randomUUID().slice(0, 8)}` : null;
  const created: ComparisonRow[] = [];
  for (let i = 0; i < pairs.length; i++) {
    const [pa, pb] = pairs[i];
    const cmp = await launchComparisonJob({
      req: c.req.raw,
      track,
      policyA: pa,
      policyB: pb,
      episodes,
      seed: seed + i * 997,
      swapSides,
      conditions,
      batchId,
      native,
      rated,
    });
    created.push(cmp);
  }

  const nameMap = new Map(getPolicies(track).map((p) => [p.id, p.name]));
  return c.json(
    {
      batchId,
      count: created.length,
      comparisons: created.map((r) => serializeComparison(r, nameMap)),
    },
    201,
  );
});

app.post("/api/comparisons/import", async (c) => {
  if (!checkAdmin(c.req.raw)) return c.json({error:"An operator key is required to publish rated results."},403);
  try {
    const ct = c.req.header("content-type") || "";
    let jsonObj: any = null;
    let policyAName: string | undefined;
    let policyBName: string | undefined;
    let controlArm: string | undefined;

    if (ct.includes("multipart/form-data")) {
      const body = await c.req.parseBody();
      const file = body.file;
      if (!file || typeof file !== "object" || !("text" in file)) {
        return c.json({ error: "Attach a .json file in field 'file'" }, 400);
      }
      jsonObj = JSON.parse(await (file as File).text());
      if (body.policyAName) policyAName = String(body.policyAName);
      if (body.policyBName) policyBName = String(body.policyBName);
      if (body.controlArm) controlArm = String(body.controlArm);
    } else {
      const body: Record<string, any> = await c.req.json<Record<string, any>>();
      jsonObj = body.data ?? body;
      policyAName = body.policyAName;
      policyBName = body.policyBName;
      controlArm = body.controlArm;
    }

    const result = importEvalJson(jsonObj, { policyAName, policyBName, controlArm });
    return c.json({ ok: true, ...result }, 201);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
  }
});

app.post("/api/isaac/:id/claim", (c) => {
  const secret = getModalConfig().secret;
  if (!secret || c.req.header("x-open-pitch-secret") !== secret) return c.json({error:"Unauthorized"},401);
  const job = getComparison(c.req.param("id"));
  if (job?.runner !== "isaac-lab" || job.status !== "queued" || job.rated)
    return c.json({error:"No queued Isaac job"},409);
  db.prepare("UPDATE comparisons SET status='running',logs='Starting Isaac Lab on Torch' WHERE id=?").run(job.id);
  const policies = [job.policy_a_id,job.policy_b_id].map(id => ({ id, sha256:getPolicy(id)!.file_sha256 }));
  return c.json({ job:serializeComparison(job), policies });
});

app.get("/api/comparisons/:id", (c) => {
  const row = getComparison(c.req.param("id"));
  if (!row) return c.json({error:"Series not found"},404);
  return c.json(serializeComparison(row,new Map(getPolicies(row.track).map(p=>[p.id,p.name]))));
});

app.post("/api/webhooks/modal", async (c) => {
  const secret = getModalConfig().secret;
  if (!secret) return c.json({error:"Webhook disabled"},403);
  {
    const provided = c.req.header("x-open-pitch-secret") || "";
    if (provided !== secret) return c.json({ error: "Unauthorized webhook" }, 401);
  }
  const body: Record<string, any> = await c.req.json<Record<string, any>>().catch(() => ({}));
  const jobId = String(body.job_id || "");
  const comp = getComparison(jobId);
  if (!comp) return c.json({ error: `Unknown job_id: ${jobId}` }, 404);

  if (comp.status !== "running" || !["modal-grf","isaac-lab"].includes(comp.runner) || comp.modal_call_id?.startsWith("sim-"))
    return c.json({error:"Inactive job"},409);
  if (body.status === "failed") {
    db.prepare("UPDATE comparisons SET status = 'failed', error = ?, logs = COALESCE(?, logs), completed_at = ? WHERE id = ?").run(
      String(body.error || "Modal evaluation failed"),
      body.logs ? String(body.logs) : null,
      new Date().toISOString(),
      jobId,
    );
    return c.json({ ok: true, status: "failed" });
  }

  if (body.status === "completed" && body.result) {
    try { persistComparisonCompletion(comp, body.result); }
    catch { return c.json({error:"Invalid execution evidence"},422); }
    return c.json({ ok: true, status: "completed" });
  }

  if (body.logs) {
    db.prepare("UPDATE comparisons SET logs = ? WHERE id = ?").run(String(body.logs), jobId);
  }
  return c.json({ ok: true, status: body.status || "running" });
});

// ---------------- STATIC ASTRO FRONTEND ----------------

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
  ".bin": "application/octet-stream",
  ".gz": "application/gzip",
};

app.get("*", (c) => {
  const urlPath = decodeURIComponent(new URL(c.req.url).pathname);
  const safeRel = normalize(urlPath).replace(/^(\.\.(\/|\\|$))+/, "").replace(/^[/\\]+/, "");
  const candidates = [
    join(DIST_DIR, safeRel),
    join(DIST_DIR, safeRel, "index.html"),
    join(DIST_DIR, `${safeRel}.html`),
  ];

  for (const candidate of candidates) {
    if (!candidate.startsWith(DIST_DIR)) continue;
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      const ext = extname(candidate).toLowerCase();
      const mime = MIME[ext] || "application/octet-stream";
      const isImmutable = urlPath.startsWith("/_astro/");
      const stream = createReadStream(candidate);
      return new Response(stream as any, {
        status: 200,
        headers: {
          "content-type": mime,
          "cache-control": isImmutable ? "public, max-age=31536000, immutable" : "public, max-age=60",
        },
      });
    }
  }

  const notFound = join(DIST_DIR, "404.html");
  if (existsSync(notFound)) {
    return new Response(createReadStream(notFound) as any, {
      status: 404,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
  return c.text("Not Found", 404);
});

const port = Number(process.env.PORT || 3000);
console.log(`[open-pitch] listening on http://0.0.0.0:${port} (DATA_DIR=${DATA_DIR}, DIST=${DIST_DIR})`);
serve({ fetch: app.fetch, port, hostname: "0.0.0.0" });
