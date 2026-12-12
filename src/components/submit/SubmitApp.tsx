import FunctionForm from "./FunctionForm";
import Tracks from "../Tracks";
import { useEffect, useRef, useState } from "react";
import { COMPETITION_TRACKS, type CompetitionTrackId } from "../../lib/site";

interface HealthInfo {
  ok: boolean;
  railway?: boolean;
  modal?: { configured: boolean; reachable: boolean; mode?: "live" | "simulated"; error?: string };
  counts?: { policies: number; comparisons: number; matches: number };
}

interface SubmittedPolicy {
  id: string;
  track: CompetitionTrackId;
  name: string;
  authors: string[];
  policyFormat: string;
  controlArm: string | null;
  fileName: string | null;
  fileSize: number | null;
  fileSha256: string | null;
  externalUrl: string | null;
  validationStatus: string;
  validation: any;
}

const TRACK_DETAILS: Record<
  CompetitionTrackId,
  {
    formats: { value: string; label: string; hint: string }[];
    defaultFormat: string;
    placeholderName: string;
    checklist: string[];
    cliExt: string;
  }
> = {
  "puffer-grf": {
    formats: [
      { value: "entity", label: "Entity observation", hint: "ADR self-play, including factored direction/button heads" },
      { value: "simple115", label: "Simple115 observation", hint: "115-float state vector → 19 actions" },
    ],
    defaultFormat: "entity",
    placeholderName: "e.g. ExampleLab-GRF-v1",
    checklist: [
      "Trained on llama887/puffer-football (Google Research Football 11v11)",
      "PyTorch checkpoint (.pt / .pth) loadable with load_frozen_policy",
      "Entity or simple115 observation → 19-action or factored direction/button head",
      "Recurrent state resets cleanly on episode start",
      "Evaluated on Modal against built-in bots & submitted policies",
    ],
    cliExt: ".pt",
  },
  quadruped: {
    formats: [
      { value: "velocity", label: "Velocity control", hint: "78-float obs → 12 joint velocity targets (6 rad/s)" },
      { value: "position", label: "Position control", hint: "78-float obs → 12 PD joint targets (Kp 25)" },
    ],
    defaultFormat: "velocity",
    placeholderName: "e.g. ExampleLab-Go2-56k",
    checklist: [
      "Unitree Go2 2v2 RSL-RL checkpoint (model_iteration_*.pt)",
      "Safe to load via torch.load(..., weights_only=True)",
      "Shared MLP actor mapping 78-float body-frame obs → 12 joint targets at 50 Hz",
      "Includes adr_state for ADR evaluation conditions",
      "Use velocity control for paired Isaac Lab matches",
    ],
    cliExt: ".pt",
  },
};

export default function SubmitApp() {
  const [track, setTrack] = useState<CompetitionTrackId>("puffer-grf");
  const [method, setMethod] = useState<"function" | "weights">("function");
  const [sourceMode, setSourceMode] = useState<"file" | "url">("file");
  const [name, setName] = useState("");
  const [authors, setAuthors] = useState("");
  const [email, setEmail] = useState("");
  const [controlArm, setControlArm] = useState("entity");
  const [repoUrl, setRepoUrl] = useState("");
  const [description, setDescription] = useState("");
  const [externalUrl, setExternalUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ policy: SubmittedPolicy } | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [origin, setOrigin] = useState("https://open-pitch-production.up.railway.app");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const trackMeta = COMPETITION_TRACKS[track];
  const detail = TRACK_DETAILS[track];

  useEffect(() => {
    setOrigin(window.location.origin);
    const params = new URLSearchParams(window.location.search);
    const qTrack = params.get("track") as CompetitionTrackId | null;
    if (params.get("method") === "weights") setMethod("weights");
    if (qTrack && Object.hasOwn(COMPETITION_TRACKS, qTrack)) {
      setTrack(qTrack);
      setControlArm(TRACK_DETAILS[qTrack].defaultFormat);
    }
    fetch("/api/health")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setHealth(d))
      .catch(() => {});
  }, []);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent("openpitch:track", { detail: track }));
  }, [track]);

  const handleTrackChange = (next: CompetitionTrackId) => {
    setTrack(next);
    setResult(null);
    setFile(null);
    setExternalUrl("");
    if (fileInputRef.current) fileInputRef.current.value="";
    setControlArm(TRACK_DETAILS[next].defaultFormat);
    setError(null);
  };

  const handleSubmit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setResult(null);

    if (!name.trim()) {
      setError("Enter a policy name.");
      return;
    }
    if (sourceMode === "file" && !file) {
      setError("Select a checkpoint file to upload, or switch to Direct URL.");
      return;
    }
    if (sourceMode === "url" && !externalUrl.trim()) {
      setError("Paste a direct http(s) URL to your checkpoint.");
      return;
    }

    setSubmitting(true);
    try {
      let res: Response;
      if (sourceMode === "file" && file) {
        const fd = new FormData();
        fd.append("track", track);
        fd.append("name", name.trim());
        fd.append("authors", authors.trim());
        if (email.trim()) fd.append("email", email.trim());
        if (controlArm) fd.append("controlArm", controlArm);
        if (repoUrl.trim()) fd.append("repoUrl", repoUrl.trim());
        if (description.trim()) fd.append("description", description.trim());
        fd.append("file", file);
        res = await fetch("/api/policies", { method: "POST", body: fd });
      } else {
        res = await fetch("/api/policies", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            track,
            name: name.trim(),
            authors: authors.trim(),
            email: email.trim() || undefined,
            controlArm,
            repoUrl: repoUrl.trim() || undefined,
            description: description.trim() || undefined,
            externalUrl: externalUrl.trim(),
          }),
        });
      }

      const data = await res.json();
      if (!res.ok) {
        setError(data.error || `Submission failed (HTTP ${res.status})`);
      } else {
        setResult(data);
        requestAnimationFrame(() => document.getElementById("receipt")?.scrollIntoView({block:"center"}));
        setName("");
        setFile(null);
        setExternalUrl("");
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error submitting policy");
    } finally {
      setSubmitting(false);
    }
  };

  const curlSnippet = `curl -X POST "${origin}/api/policies" \\
  -F "track=${track}" \\
  -F "name=MyTeam-v1" \\
  -F "authors=Your Lab" \\
  -F "controlArm=${controlArm}" \\
  -F "file=@./checkpoint${detail.cliExt}"`;

  const evalBadgeText =
    health?.modal?.mode === "live" && health?.modal?.reachable
        ? "Approved weights only"
        : "Review queue";

  const evalBadgeGood = (health?.modal?.mode === "live" && health?.modal?.reachable);

  return (
    <>
    <Tracks track={track} onChange={handleTrackChange}/>
    <div className="entry-mode" role="group" aria-label="Submission type">
      <button type="button" aria-pressed={method==="function"} onClick={()=>setMethod("function")}>Python function</button>
      <button type="button" aria-pressed={method==="weights"} onClick={()=>setMethod("weights")}>Model checkpoint</button>
    </div>
    {(["puffer-grf", "quadruped"] as const).map(id => (
      <div key={id} hidden={method !== "function" || track !== id}>
        <FunctionForm track={id} />
      </div>
    ))}
    <div hidden={method!=="weights"}>
    <div className="mt-6 grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="flex min-w-0 flex-col gap-5">
        {/* Streamlined <30s upload form */}
        <form onSubmit={handleSubmit} className="card min-w-0 p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="eyebrow">{trackMeta.family}</p>
                <span className={`chip !h-5 !text-[0.65rem] ${evalBadgeGood ? "!text-good" : "!text-warn"}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${evalBadgeGood ? "bg-good" : "bg-warn"}`} />
                  {evalBadgeText}
                </span>
              </div>
              <h2 className="h-display mt-1.5 text-3xl">{trackMeta.fullName}</h2>
            </div>
          </div>



          {/* Essential fields first */}
          <div className="mt-5 grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2">
            <label className="flex min-w-0 flex-col gap-1.5 text-sm">
              <span className="font-semibold text-fg">Policy name *</span>
              <input
                type="text"
                required
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={detail.placeholderName}
                className="w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-fg placeholder:text-muted/70"
              />
            </label>

            <label className="flex min-w-0 flex-col gap-1.5 text-sm">
              <span className="font-semibold text-fg">Observation &amp; action format</span>
              <select
                value={controlArm}
                onChange={(e) => setControlArm(e.target.value)}
                className="w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-fg"
              >
                {detail.formats.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
              <span className="text-xs text-subtle">
                {detail.formats.find((f) => f.value === controlArm)?.hint}
              </span>
            </label>
          </div>

          {/* Checkpoint file or URL */}
          <div className="mt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-fg">Checkpoint artifact *</span>
              <div className="seg" role="group" aria-label="Artifact source">
                <button type="button" aria-pressed={sourceMode === "file"} onClick={() => setSourceMode("file")}>
                  Upload file
                </button>
                <button type="button" aria-pressed={sourceMode === "url"} onClick={() => setSourceMode("url")}>
                  Direct URL
                </button>
              </div>
            </div>

            {sourceMode === "file" ? (
              <label onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault(); setFile(e.dataTransfer.files[0] || null)}} className="mt-2.5 flex cursor-pointer focus-within:ring-2 focus-within:ring-cyan flex-col items-center justify-center rounded-xl border border-dashed border-line-strong bg-bg-sunk px-5 py-6 text-center transition-colors hover:border-fg/60 hover:bg-surface-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={trackMeta.accept}
                  onChange={(e) => setFile(e.target.files?.[0] || null)}
                  className="sr-only"
                />
                <svg
                  className="h-6 w-6 text-muted"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
                {file ? (
                  <>
                    <span className="mt-2 max-w-full break-all font-mono text-sm font-semibold text-fg">{file.name}</span>
                    <span className="mt-0.5 text-xs text-good">
                      {file.size >= 1024 * 1024
                        ? `${(file.size / (1024 * 1024)).toFixed(2)} MB`
                        : `${(file.size / 1024).toFixed(1)} KB`}{" "}
                      selected · click to change
                    </span>
                  </>
                ) : (
                  <>
                    <span className="mt-2 text-sm font-semibold text-fg">Drop checkpoint or click to browse</span>
                    <span className="mt-1 text-xs text-subtle">
                          Accepted: <code className="font-mono">{trackMeta.accept}</code> · up to 250 MB
                    </span>
                  </>
                )}
              </label>
            ) : (
              <div className="mt-2.5">
                <input
                  type="url"
                  value={externalUrl}
                  onChange={(e) => setExternalUrl(e.target.value)}
                  placeholder="https://huggingface.co/.../resolve/main/model_iteration_56000.pt"
                  className="w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 py-2.5 font-mono text-sm text-fg placeholder:text-muted/70"
                />
                <p className="mt-1.5 text-xs text-subtle">
                  Public download link (Hugging Face, GitHub Release, or S3).
                </p>
              </div>
            )}
          </div>

            <p className="mt-4 text-sm text-muted">Uploads leave ratings unchanged. Native runs require approved weights. Previews use simulated scores.</p>

          {/* Optional metadata tucked cleanly out of the way */}
          <details className="mt-4 rounded-xl border border-line bg-bg-sunk/60 px-4 py-3">
            <summary className="cursor-pointer text-sm font-semibold text-fg">
              Optional metadata (authors, repository, notes)
            </summary>
            <div className="mt-3 grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
              <label className="flex min-w-0 flex-col gap-1 text-xs">
                <span className="font-semibold text-fg">Authors</span>
                <input
                  type="text"
                  value={authors}
                  onChange={(e) => setAuthors(e.target.value)}
                  placeholder="e.g. Jane Doe, Example Lab"
                  className="w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-fg placeholder:text-muted/70"
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1 text-xs">
                <span className="font-semibold text-fg">Contact email</span>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.edu"
                  className="w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-fg placeholder:text-muted/70"
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1 text-xs">
                <span className="font-semibold text-fg">Code or paper URL</span>
                <input
                  type="url"
                  value={repoUrl}
                  onChange={(e) => setRepoUrl(e.target.value)}
                  placeholder="https://github.com/..."
                  className="w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-fg placeholder:text-muted/70"
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1 text-xs">
                <span className="font-semibold text-fg">Training notes</span>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="e.g. PPO self-play, 500M steps"
                  className="w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-fg placeholder:text-muted/70"
                />
              </label>
            </div>
          </details>

          {error && (
            <div className="mt-4 rounded-xl border border-bad/40 bg-bad/10 px-4 py-3 text-sm text-bad">
              {error}
            </div>
          )}

          <div className="mt-5 flex flex-wrap gap-2.5 sm:items-center">
            <button type="submit" disabled={submitting} className="btn btn-primary h-11 px-6 disabled:opacity-60">
              {submitting ? "Uploading & validating…" : "Submit a policy"}
            </button>
            <a href={`/compare/?track=${track}`} className="btn btn-ghost h-11">
              Compare policies →
            </a>
          </div>
        </form>

        {/* Submission confirmation */}
        {result && (
          <div id="receipt" role="status" className="card border-good/40 bg-good/5 p-5 [overflow-wrap:anywhere]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="eyebrow text-good">Submitted</p>
                <h3 className="h-display mt-1 text-2xl">{result.policy.name}</h3>
              </div>
              <span className="text-xs font-mono break-all">{result.policy.id}</span>
            </div>
            <div className="mt-3 grid gap-2 text-xs text-muted sm:grid-cols-3">
              <div>
                <span className="text-subtle">Validation:</span>{" "}
                <strong className="uppercase text-fg">{result.policy.validationStatus}</strong>
              </div>
              <div>
                <span className="text-subtle">Format:</span>{" "}
                <code className="font-mono text-fg">{result.policy.policyFormat}</code>
              </div>
              {result.policy.fileSha256 && (
                <div className="truncate">
                  <span className="text-subtle">SHA-256:</span>{" "}
                  <code className="font-mono text-fg">{result.policy.fileSha256.slice(0, 16)}…</code>
                </div>
              )}
            </div>
            {result.policy.validation?.message && (
              <p className="mt-2 font-mono text-xs text-fg">{result.policy.validation.message}</p>
            )}
            <div className="mt-4 flex flex-wrap gap-2.5">
              <a
                href={`/compare/?track=${result.policy.track}&a=${encodeURIComponent(result.policy.id)}&tab=run`}
                className="btn btn-primary h-9 text-xs"
              >
                Use in comparison →
              </a>
              <a href="/leaderboard/" className="btn btn-ghost h-9 text-xs">
                View leaderboard
              </a>
            </div>
          </div>
        )}

        {/* CLI upload snippet */}
        <details className="card p-5">
          <summary className="cursor-pointer text-sm font-semibold text-fg">
            Submit from a terminal or cluster node (curl)
          </summary>
          <p className="mt-2 text-xs text-muted">
            Upload a checkpoint directly from your training cluster without downloading it locally:
          </p>
          <pre className="codeblock mt-3 text-xs" tabIndex={0}>
            {curlSnippet}
          </pre>
        </details>
      </div>

      {/* Track-aware checklist sidebar (moves cleanly above steps on mobile via natural order) */}
      <aside className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-24 lg:self-start">
        <div className="card p-6">
          <h2 className="h-display text-2xl">Before you upload</h2>
          <ul className="mt-3 flex flex-col gap-2.5 text-sm">
            {detail.checklist.map((item) => (
              <li key={item} className="flex gap-2.5">
                <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-cyan" aria-hidden="true" />
                <span className="text-muted">{item}</span>
              </li>
            ))}
          </ul>
          <p className="mt-4 border-t border-line pt-3 font-mono text-xs text-subtle">{trackMeta.engineNote}</p>
        </div>

        <div className="card p-5 text-sm">
          <p className="eyebrow">Need offline sync?</p>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            Already ran <code className="font-mono">eval_team.py</code>, <code className="font-mono">xplay</code>, or{" "}
            <code className="font-mono">attack_vs_defence.py</code> on a GPU cluster? Import the JSON on the{" "}
            <a href={`/compare/?track=${track}&tab=queue`} className="font-semibold text-fg underline">
              Queue &amp; import tab
            </a>
            .
          </p>
        </div>
      </aside>
    </div>
    </div>
    </>
  );
}
