// Checks every page for horizontal overflow at narrow widths and for runtime errors.
import { chromium } from "playwright";
const base = process.argv[2] ?? "http://localhost:4321";
const routes = ["/", "/leaderboard/", "/leaderboard/pufferfootball/11v11/", "/quadruped/", "/teams/zonal-v2/", "/arena/", "/replay/?board=pufferfootball-11v11&m=pf11-10-2455", "/rules/", "/submit/"];
const b = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
for (const w of [320, 390]) {
  const p = await b.newPage({ viewport: { width: w, height: 800 } });
  const errs: string[] = [];
  p.on("pageerror", (e) => errs.push(e.message));
  for (const r of routes) {
    await p.goto(base + r, { waitUntil: "networkidle" });
    await p.waitForTimeout(800);
    const o = await p.evaluate(() => {
      const sw = document.documentElement.scrollWidth, cw = document.documentElement.clientWidth;
      const offenders: string[] = [];
      if (sw > cw) document.querySelectorAll("body *").forEach((el) => {
        const rr = (el as HTMLElement).getBoundingClientRect();
        if (rr.right > cw + 1 && (el as HTMLElement).offsetParent !== null) offenders.push(`${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).slice(0, 60)} right=${Math.round(rr.right)}`);
      });
      return { over: sw - cw, offenders: offenders.slice(0, 4) };
    });
    if (o.over > 0) console.log(`${w}px ${r}: overflow ${o.over}px`, o.offenders);
  }
  if (errs.length) console.log(`${w}px errors:`, errs);
  await p.close();
}
await b.close();
console.log("overflow check done");
