// Deterministic math. Math.sin/cos/atan2 are implementation-defined in JS, so a
// replay simulated in Firefox could drift from one simulated in Node. Everything
// here uses only + - * / floor sqrt, which IEEE-754 pins down exactly, so the
// same seed produces the same match in every engine.

export const PI = 3.141592653589793;
export const TWO_PI = 2 * PI;
export const HALF_PI = PI / 2;

export function wrapAngle(a: number): number {
  while (a <= -PI) a += TWO_PI;
  while (a > PI) a -= TWO_PI;
  return a;
}

export function dsin(x: number): number {
  x = x - TWO_PI * Math.floor((x + PI) / TWO_PI);
  if (x > HALF_PI) x = PI - x;
  else if (x < -HALF_PI) x = -PI - x;
  const x2 = x * x;
  return (
    x *
    (1 +
      x2 *
        (-1 / 6 +
          x2 *
            (1 / 120 +
              x2 *
                (-1 / 5040 +
                  x2 * (1 / 362880 + x2 * (-1 / 39916800 + x2 * (1 / 6227020800)))))))
  );
}

export function dcos(x: number): number {
  return dsin(x + HALF_PI);
}

function datan(x: number): number {
  let sign = 1;
  if (x < 0) {
    x = -x;
    sign = -1;
  }
  let inv = false;
  if (x > 1) {
    x = 1 / x;
    inv = true;
  }
  // Two half-angle reductions bring |x| under tan(pi/16) so the series converges fast.
  x = x / (1 + Math.sqrt(1 + x * x));
  x = x / (1 + Math.sqrt(1 + x * x));
  const x2 = x * x;
  let r =
    x *
    (1 -
      x2 *
        (1 / 3 -
          x2 * (1 / 5 - x2 * (1 / 7 - x2 * (1 / 9 - x2 * (1 / 11 - x2 * (1 / 13 - x2 / 15)))))));
  r *= 4;
  if (inv) r = HALF_PI - r;
  return sign * r;
}

export function datan2(y: number, x: number): number {
  if (x > 0) return datan(y / x);
  if (x < 0) return y >= 0 ? datan(y / x) + PI : datan(y / x) - PI;
  if (y > 0) return HALF_PI;
  if (y < 0) return -HALF_PI;
  return 0;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** mulberry32: integer-only, so identical everywhere. Returns [0, 1). */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stable 32-bit hash for deriving seeds from strings and numbers. */
export function hashSeed(...parts: (string | number)[]): number {
  let h = 2166136261 >>> 0;
  const s = parts.join("|");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}
