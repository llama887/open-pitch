"""Trusted GRF adapter. Keep play, scoring and frame construction in the upstream evaluator."""
from contextlib import ExitStack
from pathlib import Path
import runpy
import sys
from sandbox import Policy

ENGINE = Path("/opt/puffer-football")


def main():
    sys.path.insert(0, str(ENGINE))
    import numpy as np
    from gfootball.env import defence, kick_hold, puffer_policy
    if sys.argv[1:2] == ["--replay"]:
        from gfootball.env import episode_outcome
        from grf_replay import record_first_episode
        path = Path(sys.argv[2])
        del sys.argv[1:3]
        episode_outcome.EpisodeOutcome = record_first_episode(episode_outcome.EpisodeOutcome, path)

    original = defence.Defence
    snapshot_layout = puffer_policy.snapshot_action_layout
    memory_window = puffer_policy.snapshot_memory_window

    class PythonTeam:
        layout = kick_hold.layout(19)
        worker = None

        def __init__(self, spec):
            self.source = Path(spec).read_bytes()

        def start_episode(self):
            if self.worker:
                self.worker.close()
            self.worker = stack.enter_context(Policy("puffer-grf", self.source))

        def act(self, rows, frames):
            return np.asarray(self.worker.act(frames[:, -115:]), dtype=np.int64)

    def is_function(spec):
        return str(spec).endswith(".policy")

    def make_team(spec, *args, **kwargs):
        return PythonTeam(spec) if is_function(spec) else original(spec, *args, **kwargs)

    def layout(spec):
        if not is_function(spec):
            return snapshot_layout(spec)
        # Upstream chooses the engine action set from the attacking file.
        # The engine must also support a checkpoint defender's extra directions.
        # SideActions still decodes every Python team's own 19-action layout.
        opponent = sys.argv[sys.argv.index("--defence") + 1]
        return snapshot_layout(opponent) if opponent.endswith(".pt") else PythonTeam.layout

    def window(spec, **kwargs):
        return None if is_function(spec) else memory_window(spec, **kwargs)

    with ExitStack() as stack:
        defence.Defence = make_team
        puffer_policy.snapshot_action_layout = layout
        puffer_policy.snapshot_memory_window = window
        runpy.run_path(str(ENGINE / "scripts/attack_vs_defence.py"), run_name="__main__")


if __name__ == "__main__":
    main()
