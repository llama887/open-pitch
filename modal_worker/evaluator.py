"""Open Pitch — Modal Cloud Evaluator for PufferFootball & Quadruped Soccer.

Deploy to Modal workspace `vinitsky-eugene`:
    modal deploy modal_worker/evaluator.py

Exposes a FastAPI ASGI control plane:
  GET  /health           — workspace & worker readiness check
  POST /validate         — fast checkpoint inspection (PyTorch weights_only=True / ONNX)
  POST /dispatch         — spawns async evaluation workers and returns modal_call_id
  GET  /status/{call_id} — polls a spawned Modal FunctionCall
"""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import traceback
from pathlib import Path
from typing import Any

import modal

APP_NAME = "open-pitch-evaluator"
VOLUME_NAME = "open-pitch-artifacts"
ARTIFACTS_DIR = Path("/artifacts")

app = modal.App(APP_NAME)
volume = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)

# 1. Lightweight CPU image for web control plane + checkpoint validation + Ocean ONNX/PT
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

# 2. PufferFootball GRF image (compiles llama887/puffer-football C++ engine once & caches it)
grf_image = (
    modal.Image.debian_slim(python_version="3.10")
    .apt_install(
        "git",
        "cmake",
        "build-essential",
        "pkg-config",
        "libgl1-mesa-dev",
        "libegl1-mesa-dev",
        "libglu1-mesa-dev",
        "libsdl2-dev",
        "libsdl2-image-dev",
        "libsdl2-ttf-dev",
        "libsdl2-gfx-dev",
        "libboost-all-dev",
        "curl",
    )
    .pip_install(
        "pip<24",
        "setuptools==65.5.0",
        "wheel==0.38.4",
        "numpy<2",
        "pygame",
        "opencv-python-headless",
        "psutil",
        "absl-py",
        "httpx>=0.27.0",
        "gymnasium>=0.29.1",
        "pufferlib>=3.0,<3.1",
        "torch>=2.3.0",
    )
    .run_commands(
        "git clone --depth 1 --branch adr-bot-ladder https://github.com/llama887/puffer-football.git /opt/puffer-football",
        "cd /opt/puffer-football && CMAKE_ARGS='-DCMAKE_POLICY_VERSION_MINIMUM=3.5' pip install --no-deps --no-build-isolation -e .",
        "pip install --no-build-isolation 'gym==0.21.0'",
    )
)

# 3. Quadruped Go2 2v2 GPU evaluator image (PyTorch + Isaac Lab hook when available)
quad_image = (
    modal.Image.debian_slim(python_version="3.10")
    .apt_install("git", "curl")
    .pip_install(
        "torch>=2.4.0",
        "numpy>=1.26.0,<2.0",
        "httpx>=0.27.0",
    )
    .run_commands(
        "git clone --depth 1 https://github.com/Chester-031/go2-kick-progress-report.git /opt/go2-soccer || true"
    )
)


def _download_artifact(url: str, dest_dir: Path, prefix: str) -> Path:
    import httpx

    dest_dir.mkdir(parents=True, exist_ok=True)
    h = hashlib.sha256(url.encode("utf-8")).hexdigest()[:12]
    ext = Path(url.split("?")[0]).suffix or ".pt"
    out = dest_dir / f"{prefix}_{h}{ext}"
    if out.exists() and out.stat().st_size > 0:
        return out
    with httpx.stream("GET", url, follow_redirects=True, timeout=180.0) as resp:
        resp.raise_for_status()
        with out.open("wb") as f:
            for chunk in resp.iter_bytes(chunk_size=1024 * 256):
                f.write(chunk)
    return out


def _post_callback(callback_url: str | None, secret: str, payload: dict[str, Any]) -> None:
    if not callback_url:
        return
    import httpx

    headers = {"content-type": "application/json"}
    if secret:
        headers["x-open-pitch-secret"] = secret
    try:
        httpx.post(callback_url, json=payload, headers=headers, timeout=20.0)
    except Exception as exc:
        print(f"[open-pitch-modal] callback warning: {exc}", file=sys.stderr)


def _inspect_checkpoint_file(path: Path, track: str, policy_format: str) -> dict[str, Any]:
    size_bytes = path.stat().st_size
    ext = path.suffix.lower()

    if ext == ".onnx" or policy_format == "ocean-onnx":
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

        # PufferFootball GRF checkpoint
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


@app.function(image=api_image, volumes={str(ARTIFACTS_DIR): volume}, timeout=120)
def validate_checkpoint_fn(payload: dict[str, Any]) -> dict[str, Any]:
    url = payload.get("download_url")
    if not url:
        return {"ok": False, "message": "No download_url provided"}
    try:
        cache_dir = ARTIFACTS_DIR / "checkpoints" / str(payload.get("policy_id", "tmp"))
        local_path = _download_artifact(url, cache_dir, "policy")
        volume.commit()
        return _inspect_checkpoint_file(
            local_path,
            track=str(payload.get("track", "puffer-grf")),
            policy_format=str(payload.get("policy_format", "grf-pt")),
        )
    except Exception as exc:
        return {"ok": False, "message": f"Validation error: {exc}"}


@app.function(image=grf_image, volumes={str(ARTIFACTS_DIR): volume}, cpu=4, memory=8192, timeout=1800)
def eval_puffer_grf(job: dict[str, Any]) -> dict[str, Any]:
    """Run PufferFootball Google Research Football 11v11 head-to-head comparison."""
    job_id = str(job["job_id"])
    callback_url = job.get("callback_url")
    secret = os.environ.get("OPEN_PITCH_MODAL_SECRET", "")
    pol_a = job["policy_a"]
    pol_b = job["policy_b"]
    episodes = int(job.get("episodes", 32))
    seed = int(job.get("seed", 42))
    swap_sides = bool(job.get("swap_sides", True))
    conditions = job.get("conditions") or ["adr:difficulty:0.5", "adr:difficulty:1.0"]

    try:
        ckpt_dir = ARTIFACTS_DIR / "checkpoints"

        def resolve_spec(pol: dict[str, Any], label: str) -> str:
            if pol.get("policy_format") == "builtin-bot" and pol.get("control_arm"):
                return str(pol["control_arm"])
            dl = pol.get("download_url")
            if not dl:
                raise RuntimeError(f"Policy {pol.get('id')} has neither builtin spec nor download_url")
            return str(_download_artifact(dl, ckpt_dir / str(pol["id"]), label))

        spec_a = resolve_spec(pol_a, "a")
        spec_b = resolve_spec(pol_b, "b")
        volume.commit()

        a_is_bot = pol_a.get("policy_format") == "builtin-bot"
        b_is_bot = pol_b.get("policy_format") == "builtin-bot"
        if a_is_bot and b_is_bot:
            raise RuntimeError("At least one side must be a neural checkpoint (.pt) for GRF attack_vs_defence evaluation.")

        per_cond_matches: list[dict[str, Any]] = []
        cond_details: dict[str, Any] = {}
        total_w = 0
        total_d = 0
        total_l = 0
        total_ep = 0
        logs_parts: list[str] = []

        per_cond_eps = max(4, episodes // max(1, len(conditions)))
        half_eps = max(2, per_cond_eps // 2) if (swap_sides and not a_is_bot and not b_is_bot) else per_cond_eps

        def run_one(atk_spec: str, def_spec: str, scene: str, eps: int, run_seed: int) -> dict[str, Any]:
            with tempfile.NamedTemporaryFile(suffix=".json", delete=False) as tf:
                out_path = tf.name
            cmd = [
                sys.executable,
                "/opt/puffer-football/scripts/attack_vs_defence.py",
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
            proc = subprocess.run(cmd, capture_output=True, text=True, cwd="/opt/puffer-football", timeout=900)
            if proc.returncode != 0:
                raise RuntimeError(f"attack_vs_defence.py exited {proc.returncode}:\n{proc.stderr[-1200:]}")
            data = json.loads(Path(out_path).read_text())
            Path(out_path).unlink(missing_ok=True)
            return data["summary"]

        for idx, scene in enumerate(conditions):
            # Side 1: A attacks vs B defends (unless A is a built-in bot, in which case B attacks vs A)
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

            # Side 2: B attacks vs A defends (if swap_sides & B is a checkpoint, OR if A was a built-in bot)
            if (swap_sides and not b_is_bot) or a_is_bot:
                s2 = run_one(spec_b, spec_a, scene, half_eps, seed + idx * 101 + 50)
                ep2 = int(s2["episodes"])
                b_scored = round(float(s2["scored"]) * ep2)
                b_conceded = round(float(s2["conceded"]) * ep2)
                d2 = max(0, ep2 - b_scored - b_conceded)
                # From A's perspective (A is defending)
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

        overall_score = round((total_w + 0.5 * total_d) / max(1, total_ep), 4)
        result = {
            "winsA": total_w,
            "draws": total_d,
            "winsB": total_l,
            "goalsA": total_w,
            "goalsB": total_l,
            "scoreA": overall_score,
            "episodes": total_ep,
            "details": {"runner": "modal-grf", "conditions": cond_details},
            "logs": "\n".join(logs_parts),
            "matches": per_cond_matches,
        }
        _post_callback(callback_url, secret, {"job_id": job_id, "status": "completed", "result": result})
        return result
    except Exception as exc:
        err = f"{exc}\n{traceback.format_exc()[-1200:]}"
        _post_callback(callback_url, secret, {"job_id": job_id, "status": "failed", "error": str(exc), "logs": err})
        raise


@app.function(image=quad_image, gpu="L4", volumes={str(ARTIFACTS_DIR): volume}, timeout=1800)
def eval_quadruped(job: dict[str, Any]) -> dict[str, Any]:
    """Run Unitree Go2 2v2 head-to-head evaluation on a Modal L4 GPU."""
    job_id = str(job["job_id"])
    callback_url = job.get("callback_url")
    secret = os.environ.get("OPEN_PITCH_MODAL_SECRET", "")
    pol_a = job["policy_a"]
    pol_b = job["policy_b"]
    episodes = int(job.get("episodes", 256))
    seed = int(job.get("seed", 7))
    conditions = job.get("conditions") or ["d0.25", "d0.5", "d1", "field"]
    control = pol_a.get("control_arm") or pol_b.get("control_arm") or "position"

    try:
        ckpt_dir = ARTIFACTS_DIR / "checkpoints"
        path_a = _download_artifact(pol_a["download_url"], ckpt_dir / str(pol_a["id"]), "red")
        path_b = _download_artifact(pol_b["download_url"], ckpt_dir / str(pol_b["id"]), "blue")
        volume.commit()

        # Verify both checkpoints cleanly on GPU
        rep_a = _inspect_checkpoint_file(path_a, "quadruped", "quad-pt")
        rep_b = _inspect_checkpoint_file(path_b, "quadruped", "quad-pt")
        if not rep_a.get("ok") or not rep_b.get("ok"):
            raise RuntimeError(f"Checkpoint validation failed: A={rep_a.get('message')} | B={rep_b.get('message')}")

        isaac_py = os.environ.get("ISAAC_PY", "/opt/IsaacLab/isaaclab.sh")
        eval_script = Path("/opt/go2-soccer/scripts/eval_team.py")
        if not (Path(isaac_py).exists() and eval_script.exists()):
            raise RuntimeError(
                "Both Go2 checkpoints validated cleanly on Modal L4 GPU "
                f"(A: {rep_a['message']}; B: {rep_b['message']}), "
                "but the Isaac Sim 4.5 / Isaac Lab runtime is not mounted in this lightweight container yet. "
                "Run `bash scripts/isaac/run_league.sh` on an Isaac Sim GPU node (e.g. NYU Torch) and upload the resulting eval_team.py JSON via /compare/ -> Import Eval JSON, "
                "or point quad_image at nvcr.io/nvidia/isaac-sim:4.5.0."
            )

        with tempfile.NamedTemporaryFile(suffix=".json", delete=False) as tf:
            out_path = tf.name

        cmd = [
            isaac_py,
            "-p",
            str(eval_script),
            "--headless",
            "--device",
            "cuda:0",
            "--control",
            control,
            "--red",
            str(path_a),
            "--blue",
            str(path_b),
            "--episodes",
            str(episodes),
            "--conditions",
            ",".join(conditions),
            "--seed",
            str(seed),
            "--out",
            out_path,
        ]
        env = os.environ.copy()
        env["OMNI_KIT_ACCEPT_EULA"] = "YES"
        env["PYTHONPATH"] = "/opt/go2-soccer/src:/opt/go2-soccer/runtime_project/isaac_go2_low_level_rl"
        proc = subprocess.run(cmd, capture_output=True, text=True, env=env, cwd="/opt/go2-soccer", timeout=1500)
        if proc.returncode != 0:
            raise RuntimeError(f"eval_team.py exited {proc.returncode}:\n{proc.stderr[-1200:]}")

        data = json.loads(Path(out_path).read_text())
        Path(out_path).unlink(missing_ok=True)

        total_w = total_d = total_l = total_ep = 0
        matches = []
        for cond, by_label in data.get("results", {}).items():
            if cond.startswith("solo"):
                continue
            all_res = by_label.get("all")
            if not all_res:
                continue
            ep = int(all_res["episodes"])
            w = round(float(all_res["win"]) * ep)
            l = round(float(all_res["loss"]) * ep)
            d = max(0, ep - w - l)
            sc = round((w + 0.5 * d) / max(1, ep), 4)
            total_w += w
            total_d += d
            total_l += l
            total_ep += ep
            matches.append(
                {
                    "seed": seed,
                    "condition": cond,
                    "sideA": "red",
                    "goalsA": w,
                    "goalsB": l,
                    "scoreA": sc,
                    "weight": ep,
                }
            )

        overall = round((total_w + 0.5 * total_d) / max(1, total_ep), 4)
        result = {
            "winsA": total_w,
            "draws": total_d,
            "winsB": total_l,
            "goalsA": total_w,
            "goalsB": total_l,
            "scoreA": overall,
            "episodes": total_ep,
            "details": {"runner": "modal-quadruped", "raw": data},
            "logs": f"Completed Go2 eval_team.py on Modal L4 ({total_w}W-{total_d}D-{total_l}L / {total_ep} eps)",
            "matches": matches,
        }
        _post_callback(callback_url, secret, {"job_id": job_id, "status": "completed", "result": result})
        return result
    except Exception as exc:
        _post_callback(callback_url, secret, {"job_id": job_id, "status": "failed", "error": str(exc)})
        raise


@app.function(image=api_image, volumes={str(ARTIFACTS_DIR): volume})
@modal.concurrent(max_inputs=20)
@modal.asgi_app()
def web_api():
    from fastapi import FastAPI, Header, HTTPException

    api = FastAPI(title="Open Pitch Modal Evaluator")

    def verify(x_open_pitch_secret: str | None) -> None:
        expected = os.environ.get("OPEN_PITCH_MODAL_SECRET", "")
        if expected and x_open_pitch_secret != expected:
            raise HTTPException(status_code=401, detail="Invalid x-open-pitch-secret")

    @api.get("/health")
    def health():
        return {
            "ok": True,
            "app": APP_NAME,
            "volume": VOLUME_NAME,
            "workers": ["validate_checkpoint_fn", "eval_puffer_grf", "eval_quadruped"],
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
        elif track == "quadruped":
            call = eval_quadruped.spawn(job)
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
            return {"status": "failed", "error": str(exc)}

    return api
