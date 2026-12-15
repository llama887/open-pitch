# Open Pitch

Open Pitch hosts Google Research Football 11v11 and Unitree Go2 2v2 in Isaac Lab.
This standalone repository contains the website, API, starter policies, WASI runtime builder, evaluator adapters and worker deployment code. Training repositories, engine images, uploaded files and credentials live separately.

Read the [policy function guide](docs/policies.md) for observation layouts, actions, limits and submission status.

The Astro frontend uses React for the leaderboard, submission form, comparisons and replay players for both tracks.
The Hono service serves the build and manages the SQLite competition database.

Use Node 24 and run `npm ci`, `npm run build` and `npm start` to try the site locally.
Run `npm run check:functional` to test the API with an isolated database.

## GRF replays

Open `/replays/` to watch a recorded 11v11 episode or switch to the Go2 viewer.
The four bundled showcases are fresh, **unrated** two-episode series using the benchmark
checkpoints. They restore once by ID alongside the December aggregates on new and existing
volumes. No weights or runtime credentials are needed to play them. To regenerate them,
run `python -m scripts.grf_showcases PATH_TO_TRUSTED_GRF_DIRECTORY` in the authorized Modal
workspace with the runtime built. The script verifies the three checkpoint hashes first.

In a native GRF job, the trusted adapter observes the pinned scorer's `EpisodeOutcome`
at reset and after every step. It records the first episode of each of the first two
condition/side rows at most. The scorer's trace flag omits score and game mode.
The recorder uses the same absolute raw views, including the terminal step. It does
not render, step the engine again or change actions. Run `python -m scripts.check_modal --verify-control`
to repeat the same job without recording and compare all other result fields.

Each match's optional `replay` is a base64 gzip stream in the existing private worker
result. A trusted GRF import can include the same top-level field alongside `summary`.
GRF1 starts with an eight-byte little-endian header (`<4sHBB` magic, frame count,
10 Hz, attacker on left). Each 100-byte frame (`<47hBBbbBx`) stores 11 left and 11
right XY pairs, ball XYZ (XY × 10,000, Z × 100), both scores, owner team and player,
game mode and one padding byte. The viewer freezes the last live positions on a goal
because GRF resets the terminal ball to the centre spot.

The API validates and re-compresses clips in the match transaction, storing them in
`grf_replays` in SQLite under `DATA_DIR`. Limits are 1,500 frames and 150,000 compressed
bytes per recording, 256 clips and 24 MiB of compressed data in total. Invalid or excess
clips are skipped, preserving existing links and scores. `GET /api/replays/grf` lists
available clips. `GET /api/replays/grf/{match_id}.bin` uses HTTP gzip encoding, so
browser fetch returns the decompressed GRF1 bytes. Simulated previews produce no clips.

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
The worker accepts artifacts only from the production origin. Keep the website volume private.
Only the worker needs the Linux runtime. Build and test it from the repository root on Linux x86-64 or WSL.

```sh
python3 policy_runtime/build.py
PYTHONPATH=policy_runtime python3 -m unittest discover -s tests -v
```

The build verifies SHA-256 hashes for the Wasmtime CLI and CPython WASI release before compilation.
An optional directory argument supplies the two upstream downloads offline. Keep the resulting
`policy_runtime/bin` private and rebuild it from trusted inputs. Never use participant-supplied
Wasm or precompiled images. See [Wasmtime security](https://docs.wasmtime.dev/security.html).

Deploy with Modal CLI 1.7.0 in the authorized workspace using `modal deploy modal_worker/evaluator.py`.
The default native GRF image is pinned by ID in the worker and requires access to the competition
workspace. `OPEN_PITCH_GRF_IMAGE` can select a compatible trusted image containing the directions16
engine, policy loader and `/opt/puffer-football/scripts/attack_vs_defence.py`. No local overlay is needed.
To run a two-episode CPU smoke test outside the ladder, run `python -m scripts.check_modal`.
An optional `--checkpoint` accepts one trusted local GRF checkpoint for a mixed match.

`POST /api/functions` accepts a JSON object with `track`, `name` and `source`. Each new submission
can use one sample check until the database-wide `OPEN_PITCH_FUNCTION_CHECKS` budget is used up
(default 12 lifetime attempts, including failures, 0 disables automatic checks, maximum 64).
There is a storage ceiling of 1,024 function records including archived entries. Pending entries
can be checked individually with `POST /api/functions/{id}/check` and an operator `x-admin-key`.
This does not grant native execution. Use server-side secrets only.

Set `OPEN_PITCH_APPROVED` to a comma-separated list of `sha256:policy-id` pairs
for verified existing entries. Each matching upload gets a two-hour, HTTP-only
run cookie. The default native budget is one job per track for this database.
`OPEN_PITCH_RUN_LIMIT` caps total attempts per track, including failures. Only
unrated pairwise jobs of 2–64 episodes can run. GRF uses the Modal CPU worker.
Go2 requires an operator to claim a single job with `python scripts/isaac/run_job.py --help`
and a configured SSH/Slurm host with Isaac Lab and the paired held-out evaluator at revision `b62a2ba`.
Running the same CLI with the special ID `smoke` and the host arguments launches a single two-episode starter-versus-hold test, without a website claim or callback.
For a competition job, the operator process needs `PUBLIC_URL` and `OPEN_PITCH_MODAL_SECRET`. The compute node
receives only approved artifacts and checks hashes again before starting.
Previews never run functions or load weights. Only rated matches contribute to standings.
