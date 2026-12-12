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
import shutil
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


def summarize(data, job, digests, slurm_id, commit, files):
    if data["blue_mode"] != "match" or data["control"] != "velocity" or data["seed_base"] != job["seed"]:
        raise ValueError("Mismatched simulation settings")
    red, = data["checkpoints"]
    if Path(red).name != files["a"] or Path(data["blue"]).name != files["b"]:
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
                             revision=commit, actionMode="sampled", functions=[s for s,f in files.items() if f.endswith(".policy")], blueMode="match", control="velocity"),
                logs=f"Isaac Lab · job {slurm_id} · {commit} · matched sampling · {count//2} paired starts")


def run(args, payload, *, examples=None):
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
    digests, files = {}, {}
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        for side, policy in zip("ab", payload["policies"], strict=True):
            if not re.fullmatch(r"[a-z0-9-]+", policy["id"]):
                raise ValueError("Invalid policy ID")
            data = (examples[policy["id"]] if examples is not None
                    else api(f"policies/{policy['id']}/download"))
            digests[side] = hashlib.sha256(data).hexdigest()
            if digests[side] != policy["sha256"]:
                raise ValueError("Checkpoint hash mismatch")
            fmt = policy["policyFormat"]
            if fmt not in ("python-wasi", "quad-pt"):
                raise ValueError("Unsupported Go2 policy")
            files[side] = side + (".policy" if fmt == "python-wasi" else ".pt")
            (root / files[side]).write_bytes(data)
        entry = "scripts/heldout_eval.py"
        if any(f.endswith(".policy") for f in files.values()):
            trusted = Path(__file__).resolve().parents[2] / "policy_runtime"
            for name in ["sandbox.py", "go2_entry.py", "guest.txt", "bin/wasmtime", "bin/python.cwasm"]:
                (root / name).parent.mkdir(exist_ok=True)
                shutil.copyfile(trusted / name, root / name)
            (root / "bin/wasmtime").chmod(0o755)
            entry = remote + "/go2_entry.py"
        checks = [hashlib.sha256(p.read_bytes()).hexdigest() + "  " + p.relative_to(root).as_posix()
                  for p in root.rglob("*") if p.is_file()]
        (root / "SHA256SUMS").write_text("\n".join(checks) + "\n")
        batch = f"""#!/bin/bash
set -eo pipefail
umask 077
cd {remote}
trap 'rm -f -- {remote}/{files["a"]} {remote}/{files["b"]}' EXIT
sha256sum -c SHA256SUMS
source {shlex.quote(args.environment)}
SRC={shlex.quote(args.source)}
export PYTHONPATH="$SRC/src:$SRC":{shlex.quote(args.deps)}
export OMP_NUM_THREADS=4 MKL_NUM_THREADS=4
git -C "$SRC" rev-parse --short HEAD > {remote}/revision
cd "$SRC"
"$ISAAC_PYTHON" {entry} --headless --device cuda:0 --control velocity \\
  --red {remote}/{files["a"]} --blue {remote}/{files["b"]} --blue-mode match --red-modes sampled \\
  --conditions {','.join(conditions)} --starts {episodes//(2*len(conditions))} --no-gpu-heartbeat \\
  --seed-base {seed} --action-seed {seed+1000} --out {remote}/result.json
"""
        (root / "play.sh").write_text(batch, newline="\n")
        subprocess.run(["scp", "-q", "-r", "-oBatchMode=yes", *root.iterdir(), f"{args.host}:{remote}/"], check=True)

    options = shlex.join(["--account", args.account, "--partition", args.partition])
    slurm_id = ssh(f"cd {remote} && sbatch --parsable -J pitch-go2 --gres=gpu:1 --cpus-per-task=4 "
                   f"--mem=40G --time=00:12:00 --output=worker.log {options} play.sh").split(";")[0]
    if not slurm_id.isdigit():
        raise ValueError("Slurm submission failed")
    print("Submitted", slurm_id, "in", remote, flush=True)
    if examples is None:
        api("webhooks/modal", {"job_id": args.id, "status": "running", "logs": f"Isaac Lab · Slurm {slurm_id}"})
    ssh(f"while squeue -j {slurm_id} -h 2>/dev/null | grep -q .; do sleep 10; done")
    # Keep the small log and result for the operator. Remove only this job's staged copies.
    ssh(f"cd {remote} && rm -f -- a.pt b.pt a.policy b.policy")
    data = json.loads(ssh(f"cat {remote}/result.json"))
    return summarize(data, job, digests, slurm_id, ssh(f"cat {remote}/revision"), files)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("id", help="Comparison ID or 'smoke' for one two-episode starter test without the web service")
    for arg in ("host", "account", "partition", "scratch", "environment", "source", "deps"):
        parser.add_argument("--"+arg, required=True)
    args = parser.parse_args()
    if args.id == "smoke":
        examples = {"starter": (Path(__file__).resolve().parents[2]/"public/starters/go2.py").read_bytes(),
                    "hold": b"def policy(obs): return [0.0] * 12\n"}
        smoke = {
            "job": {"config": {"conditions": ["field"]}, "episodes": 2, "seed": 2026, "rated": False, "swapSides": True},
            "policies": [{"id": name, "sha256": hashlib.sha256(data).hexdigest(), "policyFormat": "python-wasi"}
                         for name, data in examples.items()],
        }
        print(run(args, smoke, examples=examples))
        raise SystemExit(0)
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
