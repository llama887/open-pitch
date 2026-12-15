"""Regenerate the four unrated GRF showcase episodes with trusted benchmark files only."""
import argparse
import base64
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

import modal

from modal_worker.evaluator import app, play_grf

CHECKPOINTS = {
    "race-ent s0 (it140k)": ("grf_best_race_ent_s0.pt", "80898124977871a770d8775815008abd07a0af91984d5d1f32ac3b7a27e07469"),
    "race-ent s1 (it140k)": ("grf_race_ent_s1.pt", "16709a791283ee5e9686743206cf70a9db1383892a5543bb57936152b2853f01"),
    "v3-klfloor s1 (it24.6k)": ("grf_v3_klfloor_s1.pt", "c2adb795f867e046bf2bb749f2820668adf16f633c54fc60e2f299fef99d3659"),
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    out = Path("server/showcases")
    out.mkdir(exist_ok=True)
    files = {}
    for name, (filename, digest) in CHECKPOINTS.items():
        data = (args.directory / filename).read_bytes()
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f"Unexpected checkpoint digest for {name}")
        files[name] = data

    def policy(name):
        if name in CHECKPOINTS:
            return {"policy_format": "grf-pt", "sha256": CHECKPOINTS[name][1]}
        return {"policy_format": "builtin-bot", "control_arm": name}

    s0, s1, v3 = CHECKPOINTS
    manifest = []
    with modal.enable_output(), app.run():
        for a, b, difficulty, seed in [(s0, "bot:hard", "0.5", 2026), (s1, "bot:medium", "0.5", 2026),
                                       (s0, s1, "1.0", 2026), (v3, "bot:easy", "0.5", 2027)]:
            scene = "adr:difficulty:" + difficulty
            job = {"policy_a": policy(a), "policy_b": policy(b), "conditions": [scene],
                   "swap_sides": False, "episodes": 2, "seed": seed}
            result = play_grf.remote(job, {"a": files[a], **({"b": files[b]} if b in files else {})})
            clip = base64.b64decode(result["matches"][0]["replay"], validate=True)
            key = "showcase-" + hashlib.sha256(clip).hexdigest()[:12]
            (out / (key + ".bin")).write_bytes(clip)
            print(key, a, b, len(clip), "bytes")
            manifest.append({"id": key, "createdAt": datetime.now(timezone.utc).isoformat(),
                             "seed": job["seed"], "summary": {"checkpoint": a, "defence": b, "scene": scene,
                             "episodes": 2, "scored": result["winsA"] / 2, "conceded": result["winsB"] / 2}})
    (out / "index.json").write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    main()
