// Screenshot harness for the UI hill-climb. Usage:
//   npx tsx scripts/shoot.ts <outDir> [baseUrl] [route ...]
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const out = process.argv[2] ?? "shots/latest";
const base = process.argv[3] ?? "http://localhost:4321";
const routes = process.argv.slice(4).length ? process.argv.slice(4) : [
  "/", "/leaderboard/", "/leaderboard/pufferfootball/11v11/", "/quadruped/",
  "/teams/zonal-v2/", "/arena/", "/replay/?board=pufferfootball-11v11&m=pf11-10-2455", "/rules/", "/submit/",
];
const viewports = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
];
const themes = (process.env.THEMES ?? "dark,light").split(",");
mkdirSync(out, { recursive: true });
const log: string[] = [];
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
for (const vp of viewports) for (const theme of themes) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, colorScheme: theme as "dark" | "light" });
  await ctx.addInitScript((t) => { try { localStorage.setItem("theme", t); } catch {} }, theme);
  const page = await ctx.newPage();
  page.on("console", (m) => { if (!m.text().includes("GL Driver Message") && (m.type() === "error" || m.type() === "warning")) log.push(`[${vp.name}/${theme}] ${page.url()} ${m.type()}: ${m.text()}`); });
  page.on("pageerror", (e) => log.push(`[${vp.name}/${theme}] ${page.url()} pageerror: ${e.message}`));
  for (const r0 of routes) {
    let r = r0;
    if (r.includes("__first__")) r = r.replace("__first__", "qd2-01-0001");
    const name = (r0 === "/" ? "home" : r0.replace(/[/?=&]+/g, "_").replace(/^_|_$/g, "")).replace(/__first__/, "first");
    const resp = await page.goto(base + r, { waitUntil: "networkidle" });
    if (!resp || resp.status() >= 400) log.push(`[${vp.name}/${theme}] ${r} HTTP ${resp?.status()}`);
    // Scroll through so client:visible islands hydrate and IntersectionObservers fire.
    const h = await page.evaluate(() => document.body.scrollHeight);
    for (let y = 0; y < h; y += Math.round(vp.height * 0.8)) { await page.evaluate((yy) => window.scrollTo(0, yy), y); await page.waitForTimeout(250); }
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(out, `${name}--${vp.name}--${theme}.png`), fullPage: true });
  }
  await ctx.close();
}
await browser.close();
writeFileSync(join(out, "console.log.txt"), log.join("\n") || "(no console errors or warnings)");
console.log(log.length ? log.join("\n") : "no console errors");
