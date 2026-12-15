"""Read-only tap on the pinned scorer's episode statistics. No render or extra engine calls."""
import gzip
import struct
import sys

# GRF1, frame count (reset included), Hz, attacking policy is on the left.
HEADER = struct.Struct("<4sHBB")
# Left and right XY, ball XYZ, L/R goals, owner team/player, mode, padding.
FRAME = struct.Struct("<47hBBbbBx")
MAX_FRAMES = 1500
MAX_BYTES = 150_000


def pack_frame(view):
    xy = [round(float(v) * 10000) for team in ("left_team", "right_team")
          for player in view[team] for v in player]
    x, y, z = view["ball"]
    return FRAME.pack(*xy, round(float(x) * 10000), round(float(y) * 10000), round(float(z) * 100),
                      *view["score"], view["ball_owned_team"], view["ball_owned_player"], view["game_mode"])


def record_first_episode(outcome_class, path):
    """Observe the same raw left-team views passed to EpisodeOutcome by attack_vs_defence.py."""
    started = False

    class RecordingOutcome(outcome_class):
        frames = None

        def start(self, view, attacking_left, *args, **kwargs):
            nonlocal started
            result = super().start(view, attacking_left, *args, **kwargs)
            # Upstream constructs each observer with a dummy start(None, ...).
            if view is not None and not started:
                started = True
                self.attacking_left = bool(attacking_left)
                self.frames = bytearray()
                self.capture(view)
            return result

        def capture(self, view):
            try:
                if len(self.frames) >= MAX_FRAMES * FRAME.size:
                    raise ValueError("Episode too long")
                self.frames.extend(pack_frame(view))
            except Exception as exc:
                self.frames = None
                print(f"Skipping GRF recording ({type(exc).__name__})", file=sys.stderr)

        def step(self, view, *args, **kwargs):
            result = super().step(view, *args, **kwargs)
            if self.frames is not None:
                self.capture(view)
            return result

        def finish(self, *args, **kwargs):
            result = super().finish(*args, **kwargs)
            if self.frames:
                try:
                    header = HEADER.pack(b"GRF1", len(self.frames) // FRAME.size, 10, self.attacking_left)
                    data = gzip.compress(header + self.frames, compresslevel=5, mtime=0)
                    if len(data) <= MAX_BYTES:
                        path.write_bytes(data)
                except Exception as exc:
                    print(f"Skipping GRF recording ({type(exc).__name__})", file=sys.stderr)
                self.frames = None
            return result

    return RecordingOutcome
