import type { MatchEvent } from "../../sim/env";
import { BOT_BY_ID } from "../../sim/bots";

export function GoalBanner({ events, tick, a, b }: { events: MatchEvent[]; tick: number; a: string; b: string }) {
  const last = [...events].reverse().find((e) => e.type === "goal");
  if (!last || tick - last.t > 36 || tick < last.t) return null;
  const red = last.slot === 0;
  return (
    <div className="pointer-events-none absolute inset-0 grid place-items-center">
      <div
        className="h-display animate-[pop_0.35s_ease-out] rounded-xl px-5 py-2 text-4xl text-white shadow-2xl sm:text-6xl"
        style={{ background: red ? "rgba(229,72,77,0.92)" : "rgba(14,150,152,0.92)" }}
      >
        Goal <span className="text-white/80 text-2xl sm:text-3xl align-middle">· {BOT_BY_ID[red ? a : b]?.name}</span>
      </div>
      <style>{`@keyframes pop{0%{transform:scale(.7);opacity:0}100%{transform:scale(1);opacity:1}}`}</style>
    </div>
  );
}
