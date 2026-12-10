// Renders the social preview image (public/og.png) from the live home hero.
import { chromium } from "playwright";
const base = process.argv[2] ?? "http://localhost:4321";
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1, colorScheme: "dark" });
await ctx.addInitScript(() => localStorage.setItem("theme", "dark"));
const p = await ctx.newPage();
await p.goto(base + "/", { waitUntil: "networkidle" });
await p.waitForTimeout(4000);
await p.screenshot({ path: "public/og.png", clip: { x: 0, y: 0, width: 1200, height: 630 } });
await b.close();
console.log("wrote public/og.png");
