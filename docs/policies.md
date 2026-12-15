# Submit a Python policy

Open [Submit](https://open-pitch-production.up.railway.app/submit/), select **Google Research Football** or **Quadruped Go2** and choose **Python function**. Edit the example or load a UTF-8 `.py` file up to 32 KiB. Give it a public name and submit. The name, format, file digest, size, check status and match results are public. Source downloads require evaluator credentials. Never put secrets into a policy.

Define `policy(obs)`. On each call you get one list of floats for one player or robot. Derive your own features, then return the action. Use built-ins and bundled modules such as `math`. No install step, model attachment or separate data files. No NumPy, PyTorch, network, host files, printing or interactive input. The evaluator owns stdin and stdout.

A team shares an interpreter across its rows. GRF starts a fresh interpreter for each episode. Go2 processes both robots across multiple parallel environments in a batch. Write stateless code because adjacent calls can belong to different robots or episodes. Guest time and random state are unsuitable as game clocks.

## Google Research Football · 11v11

[Download the ball chaser](../public/starters/grf.py). Each input is a 115-value Simple115v2 frame in the controlled side's view. Slices use Python's exclusive upper bound.

| Slice | Contents |
| --- | --- |
| `0:22` and `22:44` | Our 11 player positions and movement vectors, interleaved x and y within each slice |
| `44:66` and `66:88` | Opponent positions and movement vectors |
| `88:91` and `91:94` | Ball position and direction, x, y and z |
| `94:97` | Possession indicators for free, ours and theirs |
| `97:108` | Active player indicators |
| `108:115` | Game mode indicators |

Rows can be masked at the start of play. Check that an indicator is present before calling `.index(1.0)`. Return one Python integer from 0 to 18. Use 0 for idle, 1 through 8 for movement from left clockwise through bottom-left, 9 for a long pass, 10 for a high pass, 11 for a short pass, 12 to shoot, 13 to sprint, 14 to release movement, 15 to release sprint, 16 to slide, 17 to dribble and 18 to release dribble.

## Quadruped Go2 · 2v2

[Download the scaling example](../public/starters/go2.py). The held-out Isaac Lab evaluator passes 78 features for one Go2. The extra features are in the robot's frame unless otherwise specified.

| Slice | Contents |
| --- | --- |
| `0:48` | Isaac Lab locomotion observation including base motion, projected gravity, commands, joint states and previous action |
| `48:52` | Ball and goal xy positions, divided by 5 and 8 respectively |
| `52:56` | Ball xy velocity divided by 3 and direction to goal |
| `56:60` | Boundary rays in front, left, back and right order |
| `60:65` | Near opponent xy position, velocity and presence |
| `65:68` | Selected goal side, time remaining and ball contact flag |
| `68:70` | Robot position relative to the ball along and across the ball-to-goal axis |
| `70:74` and `74:78` | Teammate and far opponent, each xy position divided by 5 then velocity divided by 3 |

Return a list or tuple of 12 finite numbers in `[-1, 1]` for the simulator's joint velocity controller. The evaluator adds no sampling noise to function actions. Native comparisons use paired starts and velocity control on both sides.

## Understanding the receipt

- **Sandbox passed** means that three synthetic observation batches produced correctly shaped, finite actions in bounds. It does not certify behavior on every possible observation.
- **Check failed** means the sandbox rejected this version. Fix the file and submit again. A failure never becomes a game result.
- **Pending review** means automatic checks are unavailable or their allocation is exhausted. Submitting the same active file with the same track and name returns the original receipt.
- **Compare** can show simulated previews. A preview executes neither policy. A native match needs operator approval of the exact submission ID and digest, available capacity and a compatible opponent. These trials are unrated. Recorded GRF episodes are public on [Replays](https://open-pitch-production.up.railway.app/replays/). They include player and ball positions, possession, game mode and score. Source files and model weights stay private.

## Isolation and limits

The web server stores source bytes and never interprets them. A networked broker fetches a private file and checks its SHA-256. Modal runs sample checks and GRF games in separate, single-use containers with outbound networking blocked, no bridge secret, and restricted Modal access. Go2 runs on an operator-claimed Slurm allocation. Its outer host is the trusted Isaac Lab environment.

On both paths, each Python team runs in its own Wasmtime process using a fixed CPython 3.12 WASI build. The guest receives no directory, environment, network or device grants. The host sends observations through pipes and checks binary action replies independently. Limits include 96 MiB of linear memory, instruction fuel, 5 seconds for startup and 500 ms per batch of up to 128 observations. Exceeding a limit can terminate the whole match without a score.

The sandbox reduces risk. Runtime bugs and resource exhaustion remain possible. Keep the runtime patched, restrict operator access, review exact artifacts before native execution, and retain compute quotas. For implementation details see [the host](../policy_runtime/sandbox.py), [the guest](../policy_runtime/guest.txt) and [the deployment guide](../README.md).
