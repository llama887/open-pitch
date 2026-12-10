// axe-core scan of every page in both themes. Prints violations grouped by rule.
import { chromium } from "playwright";
import { AxeBuilder } from "@axe-core/playwright";
const base = process.argv[2] ?? "http://localhost:4321";
const routes = ["/", "/leaderboard/", "/leaderboard/pufferfootball/11v11/", "/quadruped/", "/teams/zonal-v2/", "/arena/", "/replay/?board=pufferfootball-11v11&m=pf11-10-2455", "/rules/", "/submit/"];
const b = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
let total = 0;
for (const theme of ["dark", "light"]) {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript((t) => localStorage.setItem("theme", t), theme);
  const p = await ctx.newPage();
  for (const r of routes) {
    await p.goto(base + r, { waitUntil: "networkidle" });
    await p.waitForTimeout(1200);
    const res = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    for (const v of res.violations) {
      total += v.nodes.length;
      console.log(`[${theme}] ${r}  ${v.id} (${v.impact}) x${v.nodes.length}: ${v.nodes.slice(0, 2).map((n) => n.target.join(" ") + " :: " + (n.failureSummary ?? "").split("\n")[1]?.trim()).join(" || ")}`);
    }
  }
  await ctx.close();
}
await b.close();
console.log(`total violating nodes: ${total}`);
