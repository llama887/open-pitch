# Simple115v2, one row per player. Move towards the ball.
def policy(obs):
    player = obs[97:108].index(1.0) if 1.0 in obs[97:108] else 0
    x, y = obs[2 * player:2 * player + 2]
    dx, dy = obs[88] - x, obs[89] - y
    if dx * dx + dy * dy < 0.0009:
        return 12  # shoot
    if abs(dx) > abs(dy):
        return 5 if dx > 0 else 1
    return 7 if dy > 0 else 3
