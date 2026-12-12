# Open Pitch

Open Pitch hosts Google Research Football 11v11 and Unitree Go2 2v2 in Isaac Lab.
The Astro frontend uses React for the leaderboard, submission form, comparisons and Go2 replay player.
The Hono service serves the build and manages the SQLite competition database.

Use Node 24 and run `npm ci`, `npm run build` and `npm start` to try the site locally.
Run `npm run check:functional` to test the API with an isolated database.

## Quadruped data pipeline

1. **Recordings.** List `record_team.py` `.npz` files in `isaac.config.json`. Paths are relative to `recordingsRoot`, or to the `ISAAC_RECORDINGS` env var. Each entry sets its label, control arm and how many goal and draw episodes to publish. Run `npm run isaac`. Replays are stored as gzipped int16 `.bin` files of about 30–100 KB each.
2. **Ladder.** On a GPU node with Isaac Lab, from the Go2 repo root:
   `ISAAC_PY="/path/to/isaaclab.sh -p" bash scripts/isaac/run_league.sh checkpoints.txt evals/`
   This calls the project's `eval_team.py` for every ordered pair of checkpoints. Copy `evals/*.json` into `isaac-evals/` and run `npm run isaac`.
   - Use `model_iteration_*.pt` checkpoints, because `eval_team.py` needs their `adr_state`.
   - All checkpoints in one run must use the same control arm.
3. **Source links.** The 2v2 code is only on local branches (`team-2v2`, `low-hz`). After pushing, set `QUAD.branch` in `src/lib/site.ts`, and the file names on the quadruped page become GitHub links.

## Production evaluations

Build with `npm ci && npm run build` on Node 24. Use a persistent Railway volume
mounted at `/data`. The SQLite database and private uploads live under `DATA_DIR`.
An empty database restores the public December 11 benchmark aggregates by ID.
Run `node scripts/check-evaluator.mjs` after building for an isolated loopback test.

Configure `PUBLIC_URL`, `MODAL_BASE_URL`, `OPEN_PITCH_MODAL_SECRET` (the same value in the
Modal secret named `open-pitch-bridge`) and a separate `ADMIN_KEY` for rated imports.
The worker accepts artifacts only from the production origin. Deploy the evaluator with
`modal deploy modal_worker/evaluator.py` using the matching directions16 engine and policy
loader under the ignored `modal_worker/grf_overlay` directory.

Set `OPEN_PITCH_APPROVED` to a comma-separated list of `sha256:policy-id` pairs
for verified existing entries. Each matching upload gets a two-hour, HTTP-only
run cookie. The default native budget is one job per track for this database.
`OPEN_PITCH_RUN_LIMIT` caps total attempts per track, including failures. Only
unrated pairwise jobs of 2–64 episodes can run. GRF uses the Modal CPU worker.
Go2 requires an operator to claim a single job with `python scripts/isaac/run_job.py --help`
and a configured SSH/Slurm host with Isaac Lab and the paired held-out evaluator.
The operator process needs `PUBLIC_URL` and `OPEN_PITCH_MODAL_SECRET`. The compute node
receives only approved artifacts and checks hashes again before starting.
Previews never load weights. Only rated matches contribute to standings.
