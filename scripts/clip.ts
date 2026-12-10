// Element screenshot helper: npx tsx scripts/clip.ts <url> <selector|nth-card> <out.png> [width] [wait]
import { chromium } from "playwright";
const [url, sel, out, w = "1440", wait = "3500"] = process.argv.slice(2);
const b = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const p = await b.newPage({ viewport: { width: +w, height: 900 } });
const errs: string[] = [];
p.on("pageerror", (e) => errs.push(e.message));
p.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
await p.goto(url, { waitUntil: "networkidle" });
const el = p.locator(sel).first();
await el.scrollIntoViewIfNeeded();
await p.waitForTimeout(+wait);
await el.screenshot({ path: out });
console.log(errs.join("\n") || "ok");
await b.close();
