import { BOT_BY_ID } from "../sim/bots";
import { botColor } from "../lib/site";

/** Monogram crest in the entry's fixed identity colour. */
export function Crest({ id, size = 28 }: { id: string; size?: number }) {
  const bot = BOT_BY_ID[id];
  const c = botColor(id);
  return (
    <span
      aria-hidden="true"
      className="inline-grid shrink-0 place-items-center rounded-[8px] font-display font-bold uppercase"
      style={{
        width: size,
        height: size,
        fontSize: size * 0.48,
        background: `color-mix(in oklab, ${c} 22%, var(--surface))`,
        color: "var(--fg)",
        boxShadow: `inset 0 0 0 1.5px color-mix(in oklab, ${c} 75%, transparent)`,
      }}
    >
      {bot?.mono ?? id.slice(0, 2)}
    </span>
  );
}
