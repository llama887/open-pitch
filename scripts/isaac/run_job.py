"""Claim ONE unrated Go2 job and run both uploaded actors on a bounded Slurm allocation.

Run from an operator machine with SSH access to Isaac Lab. No web credentials go
to the cluster. The login node only stages weights and submits the Slurm script.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import tempfile
from urllib.request import Request, urlopen


def api(route, body=None):
    base = os.environ["PUBLIC_URL"].rstrip("/")
    if not base.startswith("https://"):
        raise ValueError("PUBLIC_URL must use HTTPS")
    request = Request(base + "/api/" + route,
                      data=None if body is None else json.dumps(body).encode(),
                      headers={"x-open-pitch-secret": os.environ["OPEN_PITCH_MODAL_SECRET"],
                               "Content-Type": "application/json"})
    with urlopen(request, timeout=90) as response:
        return response.read() if body is None else json.load(response)


def summarize(data, job, digests, slurm_id, commit):
    if data["blue_mode"] != "match" or data["control"] != "velocity" or data["seed_base"] != job["seed"]:
        raise ValueError("Mismatched simulation settings")
    red, = data["checkpoints"]
    if Path(red).name != "a.pt" or Path(data["blue"]).name != "b.pt":
        raise ValueError("Unexpected policy paths")
    modes = data["checkpoints"][red]["modes"]["sampled"]
    conditions = {}
    wins = draws = losses = 0
    for condition in job["config"]["conditions"]:
        result = modes[condition]["all"]
        w, d, l = result["wins"], result["draws"], result["losses"]
        if w + d + l != result["episodes"] or result["episodes"] * len(modes) != job["episodes"]:
            raise ValueError("Incorrect episode count")
        wins += w
        draws += d
        losses += l
        conditions[condition] = dict(episodes=w+d+l, winsA=w, draws=d, winsB=l)
    count = wins + draws + losses
    if count != job["episodes"]:
        raise ValueError("Incomplete Isaac Lab output")
    return dict(winsA=wins, draws=draws, winsB=losses, episodes=count, scoreA=(wins + draws / 2) / count,
                details=dict(runner="isaac-lab", sha256=digests, conditions=conditions, slurm=slurm_id,
                             revision=commit, actionMode="sampled", blueMode="match", control="velocity"),
                logs=f"Isaac Lab · job {slurm_id} · {commit} · matched sampling · {count//2} paired starts")


def run(args, payload):
    job = payload["job"]
    conditions = job["config"]["conditions"]
    if not set(conditions) <= {"d0.25", "d0.5", "d1", "field"} or not conditions:
        raise ValueError("Unexpected starting condition")
    episodes, seed = int(job["episodes"]), int(job["seed"])
    if job["rated"] or not job["swapSides"] or not 2 <= episodes <= 64 or episodes % (2*len(conditions)):
        raise ValueError("Require 2 to 64 paired, unrated episodes")

    def ssh(command):
        return subprocess.check_output(["ssh", "-oBatchMode=yes", args.host, command], text=True).strip()

    remote = ssh("umask 077; mktemp -d "+shlex.quote(args.scratch.rstrip("/")+"/pitch-XXXXXXXX"))
    if not re.fullmatch(r"/[\w./-]+/pitch-\w{8}", remote):
        raise ValueError("Invalid staging directory")
    digests = {}
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        for side, policy in zip("ab", payload["policies"], strict=True):
            if not re.fullmatch(r"[a-z0-9-]+", policy["id"]):
                raise ValueError("Invalid policy ID")
            data = api(f"policies/{policy['id']}/download")
            digests[side] = hashlib.sha256(data).hexdigest()
            if digests[side] != policy["sha256"]:
                raise ValueError("Checkpoint hash mismatch")
            (root / f"{side}.pt").write_bytes(data)
        (root / "SHA256SUMS").write_text("".join(f"{v}  {k}.pt\n" for k, v in digests.items()))
        batch = f"""#!/bin/bash
set -eo pipefail
umask 077
cd {remote}
sha256sum -c SHA256SUMS
source {shlex.quote(args.environment)}
SRC={shlex.quote(args.source)}
export PYTHONPATH="$SRC/src:$SRC:{args.deps}"
export OMP_NUM_THREADS=4 MKL_NUM_THREADS=4
git -C "$SRC" rev-parse --short HEAD > {remote}/revision
cd "$SRC"
"$ISAAC_PYTHON" scripts/heldout_eval.py --headless --device cuda:0 --control velocity \\
  --red {remote}/a.pt --blue {remote}/b.pt --blue-mode match --red-modes sampled \\
  --conditions {','.join(conditions)} --starts {episodes//(2*len(conditions))} --no-gpu-heartbeat \\
  --seed-base {seed} --action-seed {seed+1000} --out {remote}/result.json
"""
        (root / "play.sh").write_text(batch, newline="\n")
        subprocess.run(["scp", "-q", "-oBatchMode=yes", *root.iterdir(), f"{args.host}:{remote}/"], check=True)

    options = shlex.join(["--account", args.account, "--partition", args.partition])
    slurm_id = ssh(f"cd {remote} && sbatch --parsable -J pitch-go2 --gres=gpu:1 --cpus-per-task=4 "
                   f"--mem=40G --time=00:12:00 --output=worker.log {options} play.sh").split(";")[0]
    if not slurm_id.isdigit():
        raise ValueError("Slurm submission failed")
    print("Submitted", slurm_id, "in", remote, flush=True)
    api("webhooks/modal", {"job_id": args.id, "status": "running", "logs": f"Isaac Lab · Slurm {slurm_id}"})
    ssh(f"while squeue -j {slurm_id} -h 2>/dev/null | grep -q .; do sleep 10; done")
    # Keep the small log and result for the operator. Remove only this job's staged copies.
    ssh(f"cd {remote} && rm -f -- a.pt b.pt")
    data = json.loads(ssh(f"cat {remote}/result.json"))
    return summarize(data, job, digests, slurm_id, ssh(f"cat {remote}/revision"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("id")
    for arg in ("host", "account", "partition", "scratch", "environment", "source", "deps"):
        parser.add_argument("--"+arg, required=True)
    args = parser.parse_args()
    if not re.fullmatch("cmp-[a-f0-9]{8}", args.id):
        parser.error("Provide a comparison ID")
    payload = api(f"isaac/{args.id}/claim", {})
    try:
        result = run(args, payload)
    except Exception as exc:
        api("webhooks/modal", dict(job_id=args.id, status="failed", error=f"Isaac Lab job failed ({type(exc).__name__})"))
        raise
    print(api("webhooks/modal", dict(job_id=args.id, status="completed", result=result)))
    print(result["logs"], result["winsA"], result["draws"], result["winsB"])
