// GRF1 is written by policy_runtime/grf_replay.py. Coordinates are absolute,
// in the left team's view. GRF scales X, Y and height independently.
export const MAX_RAW_BYTES = 8 + 1500 * 100;
export const MODES = ["Open play", "Kick-off", "Goal kick", "Free kick", "Corner", "Throw-in", "Penalty"];

export interface GrfClip {
  id: string;
  attacker: string;
  defender: string;
  attackerId: string;
  defenderId: string;
  condition: string | null;
  seed: number | null;
  rated: number;
  replayUrl: string;
  ticks: number;
}

export function decodeGrf(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(4, true);
  if (view.getUint32(0) !== 0x47524631 || count < 2 || bytes.length !== 8 + count * 100 ||
      bytes.length > MAX_RAW_BYTES || bytes[6] !== 10 || bytes[7] > 1) throw Error("Invalid GRF1 header");
  const frames = Array.from({ length: count }, (_, i) => {
    const start = 8 + i * 100;
    const xy = (offset: number) => view.getInt16(start + offset, true) / 10000;
    const owner = view.getInt8(start + 96);
    const player = view.getInt8(start + 97);
    const mode = bytes[start + 98];
    if (owner < -1 || owner > 1 || player < -1 || player > 10 || mode >= MODES.length) {
      throw Error("Invalid GRF1 frame");
    }
    return {
      players: Array.from({ length: 22 }, (_, j) => ({ x: xy(j * 4), y: xy(j * 4 + 2) })),
      ball: { x: xy(88), y: xy(90), z: view.getInt16(start + 92, true) / 100 },
      left: bytes[start + 94], right: bytes[start + 95], owner, player, mode,
    };
  });
  return { frames, hz: bytes[6], attackingLeft: !!bytes[7] };
}

export type GrfRecording = ReturnType<typeof decodeGrf>;
