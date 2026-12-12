import { createHmac } from "node:crypto";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { db, DATA_DIR, PROJECT_ROOT, UPLOADS_DIR, getPolicy } from "./db";
import { getModalConfig, isModalConfigured } from "./modalClient";
import type { ComparisonRow, PolicyRow } from "./types";

// No network credentials or access to other uploads in the process running user JS.
export function oceanWorker<T>(input: object, files: string[]): T {
  const proc = spawnSync(process.execPath, [
    "--permission", "--max-old-space-size=128",
    ...files.map(file => "--allow-fs-read=" + join(UPLOADS_DIR, file)),
    join(PROJECT_ROOT, "server/generated/ocean.mjs"),
  ], { env: { DATA_DIR }, input: JSON.stringify(input), encoding: "utf8", timeout: 20000 });
  if (proc.status !== 0) throw new Error("Ocean worker failed or exceeded the time limit");
  const output = JSON.parse(proc.stdout);
  if (output.error) throw new Error(output.error);
  return output.value;
}

// Operators approve immutable file digests, never untrusted URLs or user-supplied IDs.
export function approvedPolicy(sha: string) {
  if (!isModalConfigured()) return;
  const entry = process.env.OPEN_PITCH_APPROVED?.split(",").find(x => x.startsWith(sha + ":"));
  return entry ? getPolicy(entry.slice(65)) : undefined;
}

export function ownerProof(sha: string) {
  return createHmac("sha256", getModalConfig().secret).update("run:" + sha).digest("hex");
}

export function canRun(policy: PolicyRow, req: Request) {
  const sha = policy.file_sha256;
  return Boolean(sha && approvedPolicy(sha)?.id === policy.id && policy.validation_status === "valid"
    && req.headers.get("cookie")?.split(/; */).includes("pitch_" + sha + "=" + ownerProof(sha)));
}

export function nativeError(req: Request, a: PolicyRow, b: PolicyRow, episodes: number, conditions: string[], swap: boolean) {
  if (!canRun(a, req)) return "Upload an approved checkpoint for policy A in this browser.";
  const bot = b.kind === "baseline" && b.policy_format === "builtin-bot";
  if (!bot && !(b.file_sha256 && approvedPolicy(b.file_sha256)?.id === b.id && b.validation_status === "valid"))
    return "This opponent only has historical results. Choose a validated checkpoint or a built-in bot.";
  if (a.track === "quadruped" && (!swap || a.control_arm !== "velocity" || b.control_arm !== "velocity"))
    return "Isaac Lab requires paired starts and two velocity controllers.";
  const allowed = a.track === "quadruped" ? ["d0.25","d0.5","d1","field"] : ["adr:difficulty:0.25","adr:difficulty:0.5","adr:difficulty:1.0"];
  if (!conditions.length || conditions.length > allowed.length || new Set(conditions).size !== conditions.length || conditions.some(c => !allowed.includes(c)))
    return "Choose supported starting conditions.";
  if (episodes > 64 || episodes % (conditions.length * (swap && !bot ? 2 : 1)))
    return "Use at most 64 episodes, divided evenly across conditions and sides.";
  const count = db.prepare(`SELECT COUNT(*) AS n FROM comparisons WHERE track = ?
      AND runner IN ('modal-grf','isaac-lab') AND COALESCE(modal_call_id,'') NOT LIKE 'sim-%'`).get(a.track);
  const limit = Number(process.env.OPEN_PITCH_RUN_LIMIT || 1);
  if (!Number.isSafeInteger(limit) || limit > 100 || Number(count?.n) >= limit)
    return "The operator’s evaluation quota for this track has been used.";
}

// Reject synthetic, incomplete, mismatched and late results, including callback/poll races.
export function verifyNativeResult(comp: ComparisonRow, result: any) {
  const a = getPolicy(comp.policy_a_id), b = getPolicy(comp.policy_b_id);
  const { details, episodes, winsA, draws, winsB, scoreA } = result;
  if (!details || details.runner !== comp.runner || details.simulated || details.fallback_reason ||
      !a?.file_sha256 || details.sha256?.a !== a.file_sha256 ||
      (!b || (b.policy_format !== "builtin-bot" && (!b.file_sha256 || details.sha256?.b !== b.file_sha256))) ||
      episodes !== comp.episodes || ![winsA, draws, winsB].every(n => Number.isSafeInteger(n) && n >= 0) ||
      winsA + draws + winsB !== episodes || !Number.isFinite(scoreA) ||
      Math.abs(scoreA - (winsA + draws / 2) / episodes) > .0001)
    throw new Error("Worker returned inconsistent checkpoint or episode evidence");
}
