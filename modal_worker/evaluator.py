"""Open Pitch — Modal Cloud Evaluator for GRF and Go2.

Deploy to Modal workspace `vinitsky-eugene`:
    modal deploy modal_worker/evaluator.py --profile vinitsky-eugene

Exposes a FastAPI ASGI control plane:
  GET  /health           — workspace & worker readiness check
  POST /validate         — isolated function check or approved checkpoint inspection
  POST /dispatch         — spawns async evaluation workers and returns modal_call_id
  GET  /status/{call_id} — polls a spawned Modal FunctionCall
"""

from __future__ import annotations

import base64
import hashlib
import json
import hmac
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

import modal

APP_NAME = "open-pitch-evaluator"
SECRET_NAME = "open-pitch-bridge"

app = modal.App(APP_NAME)
shared_secret = modal.Secret.from_name(SECRET_NAME)

# 1. Lightweight CPU image for web control plane + checkpoint validation
api_image = (
    modal.Image.debian_slim(python_version="3.11")
    .pip_install(
        "fastapi[standard]>=0.115.0",
        "httpx>=0.27.0",
        "numpy>=1.26.0,<2.0",
        "onnxruntime>=1.19.0",
        "torch>=2.4.0",
    )
)

# Independently versioned native engine (directions16), identical to the benchmark image.
# The website repo owns the adapters. No local model directory or research checkout is mounted.
runtime_dir = Path(__file__).resolve().parents[1] / "policy_runtime"
if not modal.is_local():
    # Deployed functions use their image filesystem.
    runtime_dir = Path("/opt/policy_runtime")


def with_runtime(image):
    return (image.add_local_dir(runtime_dir, "/opt/policy_runtime", copy=True,
                                ignore=["**/__pycache__/**", "**/*.pyc"])
            .run_commands("chmod 755 /opt/policy_runtime/bin/wasmtime && test -f /opt/policy_runtime/bin/python.cwasm"))


if modal.is_local():
    grf_image = with_runtime(modal.Image.from_id(os.environ.get("OPEN_PITCH_GRF_IMAGE", "im-Ps9bUMfhVEYiOydaCNVgjZ")))
    check_image = with_runtime(modal.Image.debian_slim(python_version="3.11"))
else:
    grf_image = check_image = api_image


@app.function(image=check_image, block_network=True, restrict_modal_access=True, single_use_containers=True,
              cpu=(1, 1), memory=(512, 512), timeout=20, max_containers=2, retries=0)
def check_function(track: str, source: bytes) -> dict:
    sys.path.insert(0, "/opt/policy_runtime")
    from sandbox import check_policy
    return check_policy(track, source)


def _download_artifact(url: str, path: Path, expected: str) -> str:
    """Only read the site's private artifact endpoint. Never forward credentials to submitted URLs."""
    import httpx
    from urllib.parse import urlparse

    parsed = urlparse(url)
    if (parsed.scheme != "https" or parsed.hostname != "open-pitch-production.up.railway.app"
            or not parsed.path.startswith("/api/policies/") or not parsed.path.endswith("/download")):
        raise ValueError("Use an uploaded checkpoint")
    digest = hashlib.sha256()
    with httpx.stream("GET", url, timeout=45, headers={
        "x-open-pitch-secret": os.environ["OPEN_PITCH_MODAL_SECRET"]
    }) as resp:
        resp.raise_for_status()
        with path.open("wb") as out:
            for chunk in resp.iter_bytes():
                if out.tell() + len(chunk) > 250 * 1024 * 1024:
                    raise ValueError("Artifact too large")
                out.write(chunk)
                digest.update(chunk)
    if digest.hexdigest() != expected:
        raise ValueError("Artifact SHA-256 mismatch")
    return digest.hexdigest()


def _post_callback(callback_url: str | None, secret: str, payload: dict[str, Any]) -> None:
    if not callback_url:
        return
    import httpx

    headers = {"content-type": "application/json"}
    if secret:
        headers["x-open-pitch-secret"] = secret
    if callback_url != "https://open-pitch-production.up.railway.app/api/webhooks/modal":
        return
    try:
        httpx.post(callback_url, json=payload, headers=headers, timeout=20.0).raise_for_status()
    except Exception as exc:
        print(f"[open-pitch-modal] callback warning: {exc}", file=sys.stderr)


def _inspect_checkpoint_file(path: Path, track: str, policy_format: str) -> dict[str, Any]:
    size_bytes = path.stat().st_size
    ext = path.suffix.lower()
    if ext == ".onnx":
        import onnxruntime as ort

        sess = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
        inputs = [{"name": i.name, "shape": list(i.shape), "type": i.type} for i in sess.get_inputs()]
        outputs = [{"name": o.name, "shape": list(o.shape), "type": o.type} for o in sess.get_outputs()]
        return {
            "ok": True,
            "format": "onnx",
            "size_bytes": size_bytes,
            "inputs": inputs,
            "outputs": outputs,
            "message": f"Valid ONNX policy ({len(inputs)} input(s), {len(outputs)} output(s))",
        }

    if ext in (".pt", ".pth") or policy_format in ("grf-pt", "quad-pt"):
        import torch

        ckpt = torch.load(str(path), map_location="cpu", weights_only=True)
        if track == "quadruped":
            state = ckpt.get("model_state_dict", ckpt) if isinstance(ckpt, dict) else {}
            actor_weights = sorted(
                (k for k in state.keys() if k.startswith("actor.") and k.endswith(".weight")),
                key=lambda k: int(k.split(".")[1]) if k.split(".")[1].isdigit() else 999,
            )
            if not actor_weights:
                return {
                    "ok": False,
                    "format": "pytorch",
                    "size_bytes": size_bytes,
                    "keys": list(state.keys())[:16],
                    "message": "Checkpoint loaded with weights_only=True, but no actor.*.weight layers found.",
                }
            obs_dim = int(state[actor_weights[0]].shape[1])
            act_dim = int(state[actor_weights[-1]].shape[0])
            params = sum(int(t.numel()) for t in state.values() if hasattr(t, "numel"))
            has_adr = isinstance(ckpt, dict) and "adr_state" in ckpt
            ok = obs_dim in (70, 78) and act_dim == 12
            return {
                "ok": ok,
                "format": "pytorch-quad-go2",
                "size_bytes": size_bytes,
                "obs_dim": obs_dim,
                "act_dim": act_dim,
                "layers": len(actor_weights),
                "params": params,
                "has_adr_state": has_adr,
                "message": (
                    f"Valid Go2 actor ({obs_dim} -> {act_dim}, {params:,} params, adr_state={'yes' if has_adr else 'no'})"
                    if ok
                    else f"Unexpected Go2 dims ({obs_dim} -> {act_dim}); expected 78 or 70 -> 12"
                ),
            }

        if isinstance(ckpt, dict):
            state = ckpt.get("model_state_dict") or ckpt.get("state_dict") or ckpt.get("policy") or ckpt
        else:
            state = {}
        tensor_items = [(k, v) for k, v in state.items() if hasattr(v, "shape")] if isinstance(state, dict) else []
        params = sum(int(v.numel()) for _, v in tensor_items)
        obs_dim = None
        for k, v in tensor_items:
            if "normalizer" in k and "mean" in k:
                obs_dim = int(v.numel())
                break
        if obs_dim is None and tensor_items:
            first_2d = next((v for _, v in tensor_items if len(v.shape) == 2), None)
            if first_2d is not None:
                obs_dim = int(first_2d.shape[1])
        if not any(k.startswith(("actor.", "actor_direction.", "decoder.")) for k, _ in tensor_items):
            return {"ok": False, "message": "Missing GRF policy head"}
        if "actor.0.weight" in state and state["actor.0.weight"].shape[-1] in (70, 78):
            return {"ok": False, "message": "Expected a GRF checkpoint, received a Go2 actor"}
        return {
            "ok": params > 0,
            "format": "pytorch-grf",
            "size_bytes": size_bytes,
            "obs_dim": obs_dim,
            "params": params,
            "tensors": len(tensor_items),
            "message": f"Valid PyTorch checkpoint ({params:,} params, obs_dim={obs_dim or 'auto'})",
        }

    return {
        "ok": True,
        "format": policy_format,
        "size_bytes": size_bytes,
        "message": f"Artifact downloaded ({size_bytes:,} bytes)",
    }


@app.function(image=api_image, secrets=[shared_secret], timeout=90, max_containers=2)
def validate_checkpoint_fn(payload: dict[str, Any]) -> dict[str, Any]:
    try:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "policy.pt"
            sha = _download_artifact(payload["download_url"], path, payload["sha256"])
            if payload["policy_format"] == "python-wasi":
                if path.stat().st_size > 32768:
                    return {"ok": False, "message": "Policy file too large."}
                report = check_function.remote(payload["track"], path.read_bytes())
            else:
                report = _inspect_checkpoint_file(path, payload["track"], payload["policy_format"])
            return {**report, "sha256": sha}
    except Exception as exc:
        return {"ok": False, "message": f"Checkpoint inspection failed ({type(exc).__name__})"}


@app.function(image=api_image, secrets=[shared_secret], timeout=650, max_containers=1, retries=0)
def eval_puffer_grf(job: dict[str, Any]) -> dict[str, Any]:
    """The networked broker downloads artifacts but never runs a participant's code."""
    files = {}
    with tempfile.TemporaryDirectory() as directory:
        for side in "ab":
            pol = job["policy_" + side]
            if pol["policy_format"] == "builtin-bot":
                continue
            if pol["policy_format"] not in ("grf-pt", "python-wasi"):
                raise ValueError("Unsupported GRF policy")
            path = Path(directory) / side
            _download_artifact(pol["download_url"], path, pol["sha256"])
            files[side] = path.read_bytes()
    result = play_grf.remote(job, files)
    _post_callback(job.get("callback_url"), os.environ["OPEN_PITCH_MODAL_SECRET"],
                   {"job_id": job["job_id"], "status": "completed", "result": result})
    return result


@app.function(image=grf_image, block_network=True, restrict_modal_access=True, single_use_containers=True,
              cpu=(4, 4), memory=(8192, 8192), timeout=550, max_containers=1, retries=0)
def play_grf(job: dict[str, Any], files: dict[str, bytes]) -> dict:
    """No secrets, network, volumes or Modal API permissions in the game container."""
    pol_a, pol_b = job["policy_a"], job["policy_b"]
    episodes, seed = job["episodes"], job["seed"]
    swap_sides, conditions = job["swap_sides"], job["conditions"]
    artifacts: dict[str, str] = {}
    with tempfile.TemporaryDirectory() as directory:
        def resolve_spec(pol: dict[str, Any], side: str) -> str:
            if pol["policy_format"] == "builtin-bot":
                if pol["control_arm"] not in ("idle", "random", "bot:easy", "bot:medium", "bot:hard"):
                    raise ValueError("Unsupported defence")
                return pol["control_arm"]
            data = files[side]
            artifacts[side] = hashlib.sha256(data).hexdigest()
            if not hmac.compare_digest(artifacts[side], pol["sha256"]):
                raise ValueError("Artifact hash mismatch")
            suffix = ".policy" if pol["policy_format"] == "python-wasi" else ".pt"
            local = Path(directory) / (side + suffix)
            local.write_bytes(data)
            return str(local)

        spec_a = resolve_spec(pol_a, "a")
        spec_b = resolve_spec(pol_b, "b")
        a_is_bot = pol_a["policy_format"] == "builtin-bot"
        b_is_bot = pol_b["policy_format"] == "builtin-bot"
        if a_is_bot and b_is_bot:
            raise ValueError("Provide at least one checkpoint")
        sides = 2 if swap_sides and not (a_is_bot or b_is_bot) else 1
        if not 1 <= len(conditions) <= 4 or not 2 <= episodes <= 64 or episodes % (len(conditions) * sides):
            raise ValueError("Episodes must divide evenly across scenes and sides")

        per_cond_matches: list[dict[str, Any]] = []
        cond_details: dict[str, Any] = {}
        total_w = total_d = total_l = total_ep = 0
        logs_parts: list[str] = ["[modal-grf] Running native Google Research Football C++ engine (llama887/puffer-football)"]

        half_eps = episodes // (len(conditions) * sides)

        # One episode per condition/side row, at most two in the entire evaluation.
        recordings = {}

        def run_one(atk_spec: str, def_spec: str, scene: str, eps: int, run_seed: int) -> dict[str, Any]:
            index = len(per_cond_matches)
            record = index < 2 and job.get("record_replays", True)
            path = Path(directory) / f"replay-{index}.bin"
            out_path = str(Path(directory) / "match.json")
            cmd = [
                sys.executable,
                "/opt/policy_runtime/grf_entry.py",
                *(["--replay", str(path)] if record else []),
                "--checkpoint",
                atk_spec,
                "--defence",
                def_spec,
                "--scene",
                scene,
                "--episodes",
                str(eps),
                "--seed",
                str(run_seed),
                "--output",
                out_path,
            ]
            proc = subprocess.run(cmd, capture_output=True, text=True, cwd="/opt/puffer-football", timeout=480)
            if proc.returncode != 0:
                raise RuntimeError(f"attack_vs_defence.py exited {proc.returncode}:\n{proc.stderr[-1200:]}")
            data = json.loads(Path(out_path).read_text())
            Path(out_path).unlink(missing_ok=True)
            summary = data["summary"]
            if (summary["checkpoint"] != atk_spec or summary["defence"] != def_spec
                    or len(data["episodes"]) != eps or summary["episodes"] != eps):
                raise ValueError("Engine returned inconsistent policy or episode data")
            if record:
                try:
                    if 0 < path.stat().st_size <= 150_000:
                        recordings[index] = base64.b64encode(path.read_bytes()).decode("ascii")
                except OSError:
                    logs_parts.append(f"[{scene}] Recording unavailable")
            return {k: summary[k] for k in ("episodes", "scored", "conceded", "steps")}

        for idx, scene in enumerate(conditions):
            if not a_is_bot:
                s1 = run_one(spec_a, spec_b, scene, half_eps, seed + idx * 101)
                ep1 = int(s1["episodes"])
                w1 = round(float(s1["scored"]) * ep1)
                l1 = round(float(s1["conceded"]) * ep1)
                d1 = max(0, ep1 - w1 - l1)
                sc1 = (w1 + 0.5 * d1) / max(1, ep1)
                total_w += w1
                total_d += d1
                total_l += l1
                total_ep += ep1
                per_cond_matches.append(
                    {
                        "seed": seed + idx * 101,
                        "condition": f"{scene} (A attacks)",
                        "sideA": "red",
                        "goalsA": w1,
                        "goalsB": l1,
                        "scoreA": round(sc1, 4),
                        "weight": ep1,
                    }
                )
                cond_details[f"{scene}:A_attacks"] = s1
                logs_parts.append(f"[{scene}] A attacks vs B: {w1}W-{d1}D-{l1}L ({ep1} eps)")

            if (swap_sides and not b_is_bot) or a_is_bot:
                s2 = run_one(spec_b, spec_a, scene, half_eps, seed + idx * 101 + 50)
                ep2 = int(s2["episodes"])
                b_scored = round(float(s2["scored"]) * ep2)
                b_conceded = round(float(s2["conceded"]) * ep2)
                d2 = max(0, ep2 - b_scored - b_conceded)
                w2 = b_conceded
                l2 = b_scored
                sc2 = (w2 + 0.5 * d2) / max(1, ep2)
                total_w += w2
                total_d += d2
                total_l += l2
                total_ep += ep2
                per_cond_matches.append(
                    {
                        "seed": seed + idx * 101 + 50,
                        "condition": f"{scene} (B attacks)",
                        "sideA": "blue",
                        "goalsA": w2,
                        "goalsB": l2,
                        "scoreA": round(sc2, 4),
                        "weight": ep2,
                    }
                )
                cond_details[f"{scene}:B_attacks"] = s2
                logs_parts.append(f"[{scene}] B attacks vs A: A={w2}W-{d2}D-{l2}L ({ep2} eps)")

        for index, recording in recordings.items():
            per_cond_matches[index]["replay"] = recording

        overall_score = round((total_w + 0.5 * total_d) / max(1, total_ep), 4)
        result = {
            "winsA": total_w,
            "draws": total_d,
            "winsB": total_l,
            "goalsA": total_w,
            "goalsB": total_l,
            "scoreA": overall_score,
            "episodes": total_ep,
            "details": {"runner": "modal-grf", "formats": [pol_a["policy_format"], pol_b["policy_format"]], "sha256": artifacts, "conditions": cond_details},
            "logs": "\n".join(logs_parts),
            "matches": per_cond_matches,
        }
        return result


@app.function(image=api_image, secrets=[shared_secret], max_containers=2, timeout=120)
@modal.concurrent(max_inputs=20)
@modal.asgi_app()
def web_api():
    from fastapi import FastAPI, Header, HTTPException

    api = FastAPI(title="Open Pitch Modal Evaluator")

    def verify(x_open_pitch_secret: str | None) -> None:
        expected = os.environ.get("OPEN_PITCH_MODAL_SECRET", "")
        if not expected or not hmac.compare_digest(x_open_pitch_secret or "", expected):
            raise HTTPException(status_code=401, detail="Invalid x-open-pitch-secret")

    @api.get("/health")
    def health():
        return {
            "ok": True,
            "app": APP_NAME,
            "workspace": "vinitsky-eugene",
            "workers": ["validate_checkpoint_fn", "check_function", "eval_puffer_grf", "play_grf"],
        }

    @api.post("/validate")
    def validate(payload: dict[str, Any], x_open_pitch_secret: str | None = Header(default=None)):
        verify(x_open_pitch_secret)
        return validate_checkpoint_fn.remote(payload)

    @api.post("/dispatch")
    def dispatch(job: dict[str, Any], x_open_pitch_secret: str | None = Header(default=None)):
        verify(x_open_pitch_secret)
        track = str(job.get("track", ""))
        if track == "puffer-grf":
            call = eval_puffer_grf.spawn(job)
        else:
            raise HTTPException(status_code=400, detail=f"Unsupported Modal track: {track}")
        return {"ok": True, "modal_call_id": call.object_id, "track": track, "status": "running"}

    @api.get("/status/{call_id}")
    def call_status(call_id: str, x_open_pitch_secret: str | None = Header(default=None)):
        verify(x_open_pitch_secret)
        fc = modal.FunctionCall.from_id(call_id)
        try:
            res = fc.get(timeout=0)
            return {"status": "completed", "result": res}
        except TimeoutError:
            return {"status": "running"}
        except Exception as exc:
            return {"status": "failed", "error": str(exc)[:500]}

    return api
