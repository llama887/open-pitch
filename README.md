# Open Pitch

A public leaderboard and project site for open multi-agent soccer, with two tracks:

- **PufferFootball**: the PufferLib Ocean `soccer` env, rated in full **11v11** only.
- **Quadruped Soccer**: Unitree Go2 2v2 in Isaac Sim / Isaac Lab, from [Chester-031/go2-kick-progress-report](https://github.com/Chester-031/go2-kick-progress-report).

**PufferFootball**
- **Browser simulation.** `src/sim/env.ts` is a TypeScript port of [`ocean/soccer/soccer.h`](https://github.com/PufferAI/PufferLib/blob/a652979e43645da638fe6666af8500cb8de3134f/ocean/soccer/soccer.h) (PufferLib 5.0 @ `a652979`), built with `PLAYERS_PER_SIDE 11` (upstream ships 5). It keeps the same physics, the same 207-float observation, the same `MultiDiscrete([3]*22)` actions and the same scoring. The spawn fallback table lists five positions, so C zero-fills players six to eleven, and the port does the same. To build the native env at 11v11, set `PLAYERS_PER_SIDE 11` and give `ACT_SIZES` 22 entries (see `/submit/`). Spawns use a seeded Mulberry32 RNG and trig uses fixed polynomials, so any seed replays identically in every browser.
- **House bots and ratings.** Nine scripted house bots (`src/sim/bots.ts`) play an 11v11 round robin. Ratings are a Bradley–Terry fit on the Elo scale, with a paired cluster bootstrap and rank ranges (`src/league/rating.ts`).
- **Arena and replays.** You can run any matchup or take over a player. Every rated match replays from its seed and is checked against the record.

**Quadruped Soccer**
- **Real recordings, not an animation.** The page plays recordings written by the project's `scripts/record_team.py`: 19 Go2 link poses per robot at 50 Hz, drawn in three.js on the real 8 × 5 m pitch.
- **Events.** Floor contact, ball touches and robot contact are recomputed with `team_env.py`'s own definitions.
- **Ladder.** It is fitted from `scripts/eval_team.py` checkpoint-vs-checkpoint results. Until those exist, it is published as pending, with no invented numbers.

## Commands

| Command | What it does |
| --- | --- |
| `npm install` | Install dependencies. |
| `npm run dev` | Dev server at http://localhost:4321. |
| `npm run league` | Re-run the PufferFootball season, write `src/data/league.json` and `public/data/*.json`, and rebundle the standalone tools. Takes about 2 minutes and is deterministic. |
| `npm run isaac` | Import the quadruped track: the recordings listed in `isaac.config.json`, plus any `eval_team.py` JSON in `isaac-evals/`. Writes `src/data/isaac.json` and `public/isaac/`. |
| `npm run build` | Static build to `dist/`. Runs `npm run cli` first. |
| `npm run preview` | Serve `dist/`. |

Standalone tools are published with the site:

- `public/source/run-match.mjs` replays one PufferFootball match: `node run-match.mjs pufferfootball-11v11 bully zonal-v2 2639448644 [--json]` (rated match `pf11-10-2455`).
- `public/source/build-league.mjs` regenerates the PufferFootball table: `node build-league.mjs --out ./data`. It prints the same `sourceHash` as `league.json`.

## Quadruped data pipeline

1. **Recordings.** List `record_team.py` `.npz` files in `isaac.config.json`. Paths are relative to `recordingsRoot`, or to the `ISAAC_RECORDINGS` env var. Each entry sets its label, control arm and how many goal and draw episodes to publish. Run `npm run isaac`. Replays are stored as gzipped int16 `.bin` files of about 30–100 KB each.
2. **Ladder.** On a GPU node with Isaac Lab, from the Go2 repo root:
   `ISAAC_PY="/path/to/isaaclab.sh -p" bash scripts/isaac/run_league.sh checkpoints.txt evals/`
   This calls the project's `eval_team.py` for every ordered pair of checkpoints. Copy `evals/*.json` into `isaac-evals/` and run `npm run isaac`.
   - Use `model_iteration_*.pt` checkpoints, because `eval_team.py` needs their `adr_state`.
   - All checkpoints in one run must use the same control arm.
3. **Source links.** The 2v2 code is only on local branches (`team-2v2`, `low-hz`). After pushing, set `QUAD.branch` in `src/lib/site.ts`, and the file names on the quadruped page become GitHub links.

## Before you publish: things only you can fill in

All of this lives in `src/lib/site.ts` and `src/data/roadmap.ts`.

- **Name and branding.** `SITE.name`, `tagline` and `description`. "Open Pitch" is a placeholder.
- **`SITE.submitUrl` and `SITE.discussUrl`.** These are empty on purpose. While they're empty, the site says intake opens with the baseline release and hides the comment links. Set them, and the CTAs switch on.
- **Roadmap.** Statuses and dates are in `src/data/roadmap.ts`. The quadruped dates come from the Go2 repo's git history.
- **Quadruped fouls.** The Rules and Quadruped pages propose fouls built on the env's contact signals. Thresholds and penalties are listed as open questions.
- **Deploying under a sub-path** (for example GitHub Pages at `/<repo>/`). Set `base` in `astro.config.mjs`; every link goes through `href()`.

## Quality checks

These scripts drove the UI hill-climb: screenshots reviewed by a two-model council, plus automated scores.

| Script | Checks |
| --- | --- |
| `npm run check:functional` | 20 interaction checks: 11v11-only arena and its observation inspector, keyboard and touch control, sorting focus, replay verification and keys, the head-to-head keyboard grid and match browser, team pages, Isaac replay loading and deep links, redirects for retired URLs, static routes. |
| `npm run check:a11y` | axe-core WCAG 2.1 AA scan in both themes. |
| `npm run check:overflow` | Horizontal overflow at 320 and 390 px. |
| `npm run shots -- shots/round-N` | Full-page screenshots of every page: desktop and mobile, dark and light. |

The scripts expect `npm run preview` to be running. Install Chromium once with `npx playwright install chromium`.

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
