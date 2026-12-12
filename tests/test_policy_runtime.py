"""Run on Linux with PYTHONPATH=policy_runtime after building the trusted runtime."""
import os
from pathlib import Path
import time
import unittest
from unittest.mock import patch

from sandbox import Policy, PolicyError, check_actions, check_policy

GRF, GO2 = "puffer-grf", "quadruped"
STARTERS = Path(__file__).resolve().parents[1] / "public/starters"


class PolicyRuntimeTest(unittest.TestCase):
    def test_starters(self):
        for track, name, width in [(GRF, "grf", 115), (GO2, "go2", 78)]:
            result = check_policy(track, (STARTERS / (name + ".py")).read_bytes())
            self.assertTrue(result["ok"], result)
            self.assertEqual((result["frames"], result["width"]), (3, width))

    def test_transform_full_batch_and_isolated_state(self):
        code = b"""import math
counter = 0
def policy(obs):
    global counter
    counter += 1
    return [math.tanh(obs[0]) if counter == 1 else 0] * 12
"""
        with Policy(GO2, code) as a, Policy(GO2, code) as b:
            rows = [[1.0] * 78] * 128
            actions = a.act(rows)
            self.assertEqual(len(actions), 128)
            self.assertAlmostEqual(actions[0][0], .76159416)
            self.assertEqual(actions[1], [0] * 12)
            self.assertEqual(a.act(rows)[0], [0] * 12)
            self.assertEqual(b.act(rows)[0], actions[0])
            with self.assertRaises(PolicyError):
                a.act([[0.] * 77])

    def test_cannot_read_host_environment_or_files(self):
        code = b"""import os
def policy(obs):
    assert 'PITCH_TEST' not in os.environ
    for name in ('/etc/hostname', 'python.cwasm'):
        try:
            open(name, 'rb')
        except OSError:
            continue
        raise AssertionError
    return 0
"""
        with patch.dict(os.environ, PITCH_TEST="private"):
            self.assertTrue(check_policy(GRF, code)["ok"])

    def test_reject_bad_outputs_or_programs(self):
        for track, code in [(GRF,b"pass"), (GRF,b"\xff"), (GRF,b"a"*32769),
                            (GRF,b"def policy(o): return True"), (GRF,b"def policy(o): return 19"),
                            (GRF,b"def policy(o): raise RuntimeError('do not reveal me')"),
                            (GO2,b"def policy(o): return [0]*11"),
                            (GO2,b"def policy(o): return [1.01]*12"),
                            (GO2,b"def policy(o): return [float('nan')]*12")]:
            with self.subTest(track=track, length=len(code)):
                report = check_policy(track, code)
                self.assertFalse(report["ok"])
                self.assertNotIn("do not reveal me", str(report))

    def test_host_checks_untrusted_binary_actions(self):
        for track, value in [(GRF, 0.5), (GRF, 19.), (GO2, float('nan')), (GO2, float('inf')), (GO2, -1.01)]:
            with self.assertRaises(PolicyError):
                check_actions(track, [value])

    def test_resource_limits(self):
        for code in (b"def policy(obs):\n while True: pass", b"bytearray(200000000)",
                     b"print('x'*1000000)", b"def policy(o): return input()"):
            start = time.monotonic()
            self.assertFalse(check_policy(GRF, code)["ok"])
            self.assertLess(time.monotonic() - start, 7)


if __name__ == "__main__":
    unittest.main()
