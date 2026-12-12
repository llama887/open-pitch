// Checks every page for horizontal overflow at narrow widths and for runtime errors.
import { chromium } from "playwright";
const base = process.argv[2] ?? "http://localhost:4321";
const routes = ["/", "/leaderboard/", "/quadruped/", "/rules/", "/submit/", "/compare/"];
const b = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
for (const w of [320, 390]) {
  const p = await b.newPage({ viewport: { width: w, height: 800 } });
  const errs: string[] = [];
  // Include a waiting entry even on an empty development database. Its cells
  // must align with rated rows after responsive columns disappear.
  await p.route("**/api/leaderboard?*", async route => {
    const response = await route.fetch();
    const board = await response.json();
    board.unratedPolicies.push({id:"layout-check",name:"Starter",kind:"submission",authors:[]});
    await route.fulfill({response, json:board});
  });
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
    if (o.over > 0) errs.push(r+" overflows by "+o.over+"px "+o.offenders.join(", "));
    if (r === "/leaderboard/") {
      await p.locator(".ladder tbody tr").first().waitFor();
      const aligned = await p.locator(".ladder").evaluate(table => {
        const right = table.querySelector("thead tr")!.lastElementChild!.getBoundingClientRect().right;
        return Array.from(table.querySelectorAll("tbody tr")).every(row =>
          Math.abs(row.lastElementChild!.getBoundingClientRect().right - right) < 1);
      });
      if (!aligned) errs.push("Ladder matchup links are misaligned");
    }
  }
  if (errs.length) { console.error(`${w}px errors`, errs); process.exitCode = 1; }
  await p.close();
}
await b.close();
console.log("overflow check done");
