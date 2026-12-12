"""Run one unrated, two-episode GRF check directly on Modal, outside the competition DB."""
import argparse
import hashlib
from pathlib import Path

import modal

from modal_worker.evaluator import app, check_function, play_grf


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, help="Trusted GRF checkpoint to play against the starter")
    args = parser.parse_args()
    source = Path("public/starters/grf.py").read_bytes()
    starter = {"policy_format": "python-wasi", "sha256": hashlib.sha256(source).hexdigest()}
    opponent = {"policy_format": "builtin-bot", "control_arm": "bot:hard"}
    files = {"a": source}
    if args.checkpoint:
        files["b"] = args.checkpoint.read_bytes()
        opponent = {"policy_format": "grf-pt", "sha256": hashlib.sha256(files["b"]).hexdigest()}
    with modal.enable_output(), app.run():
        report = check_function.remote("puffer-grf", source)
        assert report["ok"] and report["frames"] == 3, report
        result = play_grf.remote({
            "policy_a": starter, "policy_b": opponent,
            "conditions": ["adr:difficulty:0.5"], "swap_sides": bool(args.checkpoint),
            "episodes": 2, "seed": 2026,
        }, files)
        details = result["details"]
        assert details["formats"] == ["python-wasi", opponent["policy_format"]]
        assert details["sha256"] == {k: hashlib.sha256(v).hexdigest() for k, v in files.items()}
        assert result["episodes"] == result["winsA"] + result["draws"] + result["winsB"] == 2
        print("Starter W/D/L", result["winsA"], result["draws"], result["winsB"], details["conditions"])


if __name__ == "__main__":
    main()
