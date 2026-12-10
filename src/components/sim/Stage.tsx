import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import type { FieldGeom, Frame } from "../../sim/frame";
import { drawPitch, worldSize, type DrawOpts } from "./draw2d";

export interface StageHandle {
  draw(prev: Frame, cur: Frame, alpha: number, dt: number, opts?: DrawOpts): void;
}

interface Props {
  geom: FieldGeom;
  className?: string;
  /** Accessible description of what is shown. */
  label: string;
}

/** Canvas host for the PufferFootball renderer. The parent owns the animation loop and calls draw(). */
export const Stage = forwardRef<StageHandle, Props>(function Stage({ geom, className = "", label }, ref) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useRef({ w: 0, h: 0, dpr: 1 });
  const ws = worldSize(geom);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      size.current = { w: r.width, h: r.height, dpr };
      const c = canvas.current;
      if (c) {
        c.width = Math.round(r.width * dpr);
        c.height = Math.round(r.height * dpr);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useImperativeHandle(ref, () => ({
    draw(prev, cur, alpha, _dt, opts) {
      const c = canvas.current;
      const ctx = c?.getContext("2d");
      if (!c || !ctx) return;
      const { w, h, dpr } = size.current;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawPitch(ctx, geom, prev, cur, alpha, w, h, opts);
    },
  }), [geom]);

  return (
    <div ref={wrap} className={`relative w-full overflow-hidden bg-pitch ${className}`} style={{ aspectRatio: `${ws.w / ws.h}` }} role="img" aria-label={label}>
      <canvas ref={canvas} className="absolute inset-0 h-full w-full" />
    </div>
  );
});
