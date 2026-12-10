#!/usr/bin/env bash
# Round-robin evaluation for the quadruped ladder.
#
# Run on a GPU node with Isaac Lab, from the root of the Go2 soccer repo
# (the branch with the 2v2 code: scripts/eval_team.py). Every ordered pair of
# checkpoints plays once as red and once as blue, using the project's own
# evaluator. Results are eval_team.py JSON files; copy them into this site's
# isaac-evals/ folder and run `npm run isaac`.
#
#   ISAAC_PY="/path/to/isaaclab.sh -p" bash run_league.sh checkpoints.txt evals/
#
# checkpoints.txt: one model_iteration_*.pt path per line (eval_team.py needs
# the adr_state these files carry; best_generation_*.pt files lack it).
# Env: EPISODES (default 512), CONTROL (position|velocity, default position),
# EXTRA_PYTHONPATH (the rsl-rl / tensordict --target folder, as in the README).
# All checkpoints in one run must use the same control arm.
set -euo pipefail

LIST=${1:?usage: run_league.sh checkpoints.txt [out_dir]}
OUT=${2:-evals}
EPISODES=${EPISODES:-512}
CONTROL=${CONTROL:-position}
: "${ISAAC_PY:?set ISAAC_PY to the Isaac Lab python, e.g. '/opt/IsaacLab/isaaclab.sh -p'}"

export PYTHONPATH="src:runtime_project/isaac_go2_low_level_rl${EXTRA_PYTHONPATH:+:$EXTRA_PYTHONPATH}"
export OMNI_KIT_ACCEPT_EULA=YES
mkdir -p "$OUT"

mapfile -t CK < <(grep -v '^[[:space:]]*#' "$LIST" | sed '/^[[:space:]]*$/d')
if [ "${#CK[@]}" -lt 2 ]; then echo "need at least two checkpoints" >&2; exit 2; fi

for a in "${CK[@]}"; do
  for b in "${CK[@]}"; do
    [ "$a" = "$b" ] && continue
    name="$(basename "${a%.pt}")__$(basename "${b%.pt}").json"
    if [ -s "$OUT/$name" ]; then echo "skip $name (exists)"; continue; fi
    echo "== $name"
    $ISAAC_PY scripts/eval_team.py --headless --device cuda:0 --control "$CONTROL" \
      --red "$a" --blue "$b" --episodes "$EPISODES" --out "$OUT/$name"
  done
done
echo "done: $(ls "$OUT"/*.json | wc -l) result files in $OUT"
