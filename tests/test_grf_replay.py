"""Exercise the observer contract without importing the GRF engine."""
import gzip
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from grf_replay import FRAME, HEADER, record_first_episode


class Observer:
    def __init__(self):
        self.start(None, True)

    def start(self, view, attacking_left):
        self.views = [view]

    def step(self, view):
        self.views.append(view)
        return True, 0

    def finish(self):
        return len(self.views)


class RecordingTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "episode.bin"
        self.observer = record_first_episode(Observer, self.path)
        self.view = dict(left_team=[[.10, -.02]] * 11, right_team=[[-.13, .04]] * 11,
                         ball=[.1, -.22, 1.6], score=[0, 0], ball_owned_team=-1,
                         ball_owned_player=-1, game_mode=0)

    def test_first_episode_only(self):
        first = self.observer()
        first.start(self.view, False)
        goal = dict(self.view, score=[0, 1], ball_owned_team=1, ball_owned_player=9, game_mode=1)
        self.assertEqual(first.step(goal), (True, 0))
        self.assertEqual(first.finish(), 2)
        self.assertEqual(first.views, [self.view, goal])
        second = self.observer()
        second.start(self.view, True)
        second.step(self.view)
        second.finish()
        data = gzip.decompress(self.path.read_bytes())
        self.assertEqual(HEADER.unpack_from(data), (b"GRF1", 2, 10, 0))
        self.assertEqual(len(data), 208)
        self.assertEqual(FRAME.unpack_from(data, 8),
                         (1000, -200) * 11 + (-1300, 400) * 11 + (1000, -2200, 160, 0, 0, -1, -1, 0))
        self.assertEqual(FRAME.unpack_from(data, 108)[47:], (0, 1, 1, 9, 1))

    def test_bad_frames_and_overflow_leave_scoring_alone(self):
        for invalid in [dict(self.view, ball=[float("nan"), 0, 0]), dict(self.view, right_team=[]), self.view]:
            with patch("grf_replay.MAX_FRAMES", 2):
                obs = record_first_episode(Observer, self.path)()
                obs.start(self.view, True)
                obs.step(invalid)
                obs.step(self.view)
                self.assertEqual(obs.finish(), 3)
                self.assertFalse(self.path.exists())
