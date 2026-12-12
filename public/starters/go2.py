# One 78-value body-frame observation per robot.
# Example transform: scale by the largest magnitude, then clip.
def policy(obs):
    scale = max(1.0, max(abs(x) for x in obs))
    features = [x / scale for x in obs]
    return [max(-1.0, min(1.0, -0.1 * x)) for x in features[:12]]
