"""Trusted adapter for the Go2 paired-start evaluator at b62a2ba."""
from contextlib import ExitStack
from pathlib import Path
import runpy

from sandbox import Policy


def main():
    import torch
    from robot_soccer import heldout, team_train
    actor = team_train.frozen_actor
    deviation = heldout.checkpoint_std

    def load(path, device):
        if Path(path).suffix != ".policy":
            return actor(path, device)
        worker = stack.enter_context(Policy("quadruped", Path(path).read_bytes()))

        def decide(rows):
            actions = worker.act(rows.detach().cpu().tolist())
            return torch.tensor(actions, device=rows.device, dtype=rows.dtype)

        return decide, 78

    def std(path, device):
        if Path(path).suffix == ".policy":
            # The submitted function returns a complete action. Never inject model noise.
            return torch.zeros(12, device=device)
        return deviation(path, device)

    with ExitStack() as stack:
        team_train.frozen_actor = load
        heldout.checkpoint_std = std
        runpy.run_path("scripts/heldout_eval.py", run_name="__main__")


if __name__ == "__main__":
    main()
