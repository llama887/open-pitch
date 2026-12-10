// Functional checks for the hill-climb: each check passes or fails; the score is the pass count.
// Usage: npx tsx scripts/interact.ts [baseUrl]
import { chromium, type Page } from "playwright";
const base = process.argv[2] ?? "http://localhost:4321";
const b = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const results: [string, boolean, string?][] = [];
async function check(name: string, fn: (p: Page, errs: string[]) => Promise<void>, width = 1440) {
  const p = await b.newPage({ viewport: { width, height: 900 } });
  const errs: string[] = [];
  p.on("pageerror", (e) => errs.push(e.message));
  try {
    await fn(p, errs);
    if (errs.length) throw new Error("page errors: " + errs.join(" | "));
    results.push([name, true]);
  } catch (e) {
    results.push([name, false, (e as Error).message.split("\n")[0]]);
  }
  await p.close();
}

await check("arena: 11v11 only, inspector shows the 207-float observation", async (p) => {
  await p.goto(base + "/arena/?mode=5v5", { waitUntil: "networkidle" });
  if (await p.getByRole("button", { name: /^(2v2|5v5)$/ }).count()) throw new Error("format switch still present");
  await p.getByText("11v11 · full sides").waitFor({ timeout: 3000 });
  await p.getByRole("button", { name: /Observation inspector/ }).click();
  await p.getByText("207 floats").waitFor({ timeout: 3000 });
  await p.getByText("Rel #11", { exact: true }).waitFor({ timeout: 3000 });
  if (p.url().includes("mode=")) throw new Error("stale mode param kept in URL");
});
await check("arena: keyboard control moves red #1", async (p) => {
  await p.goto(base + "/arena/?red=random&cyan=random&seed=5", { waitUntil: "networkidle" });
  await p.getByRole("switch").click();
  await p.keyboard.down("w");
  await p.waitForTimeout(1200);
  await p.keyboard.up("w");
  await p.getByText("You are Red #1").waitFor({ timeout: 2000 });
});
await check("leaderboard: sort keeps focus and announces direction", async (p) => {
  await p.goto(base + "/leaderboard/pufferfootball/11v11/", { waitUntil: "networkidle" });
  const btn = p.getByRole("button", { name: /^Rating/ });
  await btn.focus();
  await p.keyboard.press("Space");
  await p.waitForTimeout(200);
  const focused = await p.evaluate(() => document.activeElement?.textContent ?? "");
  if (!focused.startsWith("Rating")) throw new Error("focus lost to: " + focused);
  const sortAttr = await p.locator("th", { has: p.getByRole("button", { name: /^Rating/ }) }).getAttribute("aria-sort");
  // Rating is the default (descending) sort, so one press flips it to ascending.
  if (sortAttr !== "ascending") throw new Error("aria-sort=" + sortAttr);
  const rows = p.locator("table", { has: p.locator("caption", { hasText: "standings" }) }).locator("tbody tr");
  const first = await rows.first().locator("td").nth(2).innerText();
  const last = await rows.last().locator("td").nth(2).innerText();
  if (parseInt(first) > parseInt(last)) throw new Error("not ascending");
});
await check("leaderboard: filter narrows rows", async (p) => {
  await p.goto(base + "/leaderboard/pufferfootball/11v11/", { waitUntil: "networkidle" });
  await p.getByPlaceholder("Filter teams").fill("zon");
  await p.waitForTimeout(150);
  const n = await p.locator("table", { has: p.locator("caption", { hasText: "standings" }) }).locator("tbody tr").count();
  if (n !== 2) throw new Error("rows=" + n);
});
await check("replay: verified badge and scrubbing", async (p) => {
  await p.goto(base + "/replay/?board=pufferfootball-11v11&m=pf11-10-2455", { waitUntil: "networkidle" });
  await p.getByText("Verified replay").waitFor({ timeout: 10000 });
  await p.getByRole("slider", { name: "Match timeline" }).fill("800");
  await p.waitForTimeout(300);
});
await check("replay: the last PufferFootball 11v11 match verifies", async (p) => {
  await p.goto(base + "/replay/?board=pufferfootball-11v11&m=pf11-10-2688", { waitUntil: "networkidle" });
  await p.getByText("Verified replay").waitFor({ timeout: 10000 });
});
await check("theme toggle flips data-theme", async (p) => {
  await p.goto(base + "/", { waitUntil: "networkidle" });
  const before = await p.evaluate(() => document.documentElement.dataset.theme);
  await p.getByRole("button", { name: /Toggle light and dark/ }).click();
  const after = await p.evaluate(() => document.documentElement.dataset.theme);
  if (before === after) throw new Error("theme unchanged");
});
await check("mobile menu opens and links", async (p) => {
  await p.goto(base + "/", { waitUntil: "networkidle" });
  await p.getByLabel("Menu").click();
  await p.getByRole("navigation", { name: "Mobile" }).getByRole("link", { name: "Rules" }).click();
  await p.waitForURL(/\/rules\//);
}, 390);
await check("team page: one 11v11 board, no tabs", async (p) => {
  await p.goto(base + "/teams/bully/?board=pufferfootball-5v5", { waitUntil: "networkidle" });
  if (await p.getByRole("tab").count()) throw new Error("tabs still rendered");
  const vis = await p.locator('[data-panel="pufferfootball-11v11"]').isVisible();
  if (!vis) throw new Error("11v11 panel hidden");
});

await check("replay: arrows seek after clicking a control", async (p) => {
  await p.goto(base + "/replay/?board=pufferfootball-11v11&m=pf11-10-2688", { waitUntil: "networkidle" });
  await p.getByText("Verified replay").waitFor({ timeout: 10000 });
  await p.getByRole("button", { name: "2×" }).click();
  await p.getByRole("button", { name: "Pause" }).click();
  const before = await p.getByRole("slider", { name: "Match timeline" }).inputValue();
  await p.getByRole("button", { name: "1×" }).click();
  await p.keyboard.press("ArrowRight");
  await p.waitForTimeout(200);
  const after = await p.getByRole("slider", { name: "Match timeline" }).inputValue();
  if (+after - +before < 90) throw new Error(`moved ${+after - +before} ticks`);
});
await check("head-to-head is a single tab stop with arrow navigation", async (p) => {
  await p.goto(base + "/leaderboard/pufferfootball/11v11/", { waitUntil: "networkidle" });
  await p.locator("[role=grid]").scrollIntoViewIfNeeded();
  await p.waitForTimeout(800);
  const stops = await p.locator("[role=grid] td[tabindex='0']").count();
  if (stops !== 1) throw new Error("tab stops=" + stops);
  await p.locator("[role=grid] td[tabindex='0']").focus();
  await p.keyboard.press("ArrowDown");
  const label = await p.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
  if (!label.includes("versus")) throw new Error("focus not on a cell");
});
await check("static routes: /teams/, /source/bots.txt, 404", async (p) => {
  for (const [r, code] of [["/teams/", 200], ["/source/bots.txt", 200], ["/nope/", 404]] as const) {
    const res = await p.goto(base + r);
    if (res?.status() !== code) throw new Error(`${r} -> ${res?.status()}`);
  }
});

await check("retired 2v2 and 5v5 URLs lead to 11v11", async (p) => {
  for (const m of ["2v2", "5v5"]) {
    await p.goto(base + `/leaderboard/pufferfootball/${m}/`);
    await p.waitForURL(/\/leaderboard\/pufferfootball\/11v11\//, { timeout: 5000 });
  }
  await p.goto(base + "/replay/?board=pufferfootball-2v2&m=pf2-10-2444", { waitUntil: "networkidle" });
  await p.getByText(/rated 11v11 only/).waitFor({ timeout: 5000 });
  await p.getByRole("link", { name: "Go to the 11v11 leaderboard" }).waitFor({ timeout: 2000 });
});
{
  const ctx = await b.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  const errs: string[] = [];
  p.on("pageerror", (e) => errs.push(e.message));
  try {
    await p.goto(base + "/arena/", { waitUntil: "networkidle" });
    await p.getByRole("button", { name: /^Play as Red #1$/ }).first().click();
    await p.getByLabel("Touch controls for Red #1").waitFor({ state: "visible", timeout: 3000 });
    if (errs.length) throw new Error(errs.join(" | "));
    results.push(["arena: touch pad appears on a tablet", true]);
  } catch (e) { results.push(["arena: touch pad appears on a tablet", false, (e as Error).message.split(String.fromCharCode(10))[0]]); }
  await ctx.close();
}

await check("submit: the CLI example links to a verified replay", async (p) => {
  await p.goto(base + "/submit/", { waitUntil: "networkidle" });
  const href = await p.getByRole("link", { name: /^pf11-/ }).first().getAttribute("href");
  await p.goto(base + href!, { waitUntil: "networkidle" });
  await p.getByText("Verified replay").waitFor({ timeout: 8000 });
  if (!(await p.getByText("Bully 2–1 Zonal v2").count())) throw new Error("wrong match");
});

await check("head-to-head cell lists that pairing in the match browser", async (p) => {
  await p.goto(base + "/leaderboard/pufferfootball/11v11/", { waitUntil: "networkidle" });
  await p.locator("[role=grid]").scrollIntoViewIfNeeded();
  await p.waitForTimeout(600);
  await p.locator("[role=grid] td[tabindex='0']").click();
  await p.getByRole("button", { name: /^List these \d+ matches$/ }).click();
  await p.getByText(/^\d+ matches$/).waitFor({ timeout: 8000 });
  const n = parseInt(await p.getByText(/^\d+ matches$/).innerText());
  if (n !== 80 && n !== 56) throw new Error("pairing rows=" + n);
});
await check("match browser: focus lands on Round after opening", async (p) => {
  await p.goto(base + "/leaderboard/pufferfootball/11v11/", { waitUntil: "networkidle" });
  const btn = p.getByRole("button", { name: /Browse every match/ });
  await btn.scrollIntoViewIfNeeded();
  await p.waitForTimeout(500);
  await btn.focus();
  await p.keyboard.press("Enter");
  await p.waitForTimeout(1500);
  const tag = await p.evaluate(() => document.activeElement?.tagName);
  if (tag !== "SELECT") throw new Error("focus on " + tag);
});

await check("quadruped: Isaac Sim recording loads and renders", async (p) => {
  await p.goto(base + "/quadruped/?rec=pilot9-velocity-it9600&ep=match_e3", { waitUntil: "networkidle" });
  await p.locator("#replays").scrollIntoViewIfNeeded();
  for (let i = 0; i < 20 && (await p.getByText("Loading Isaac Sim recording").count()); i++) await p.waitForTimeout(500);
  if (await p.getByText(/Could not load|not available/).count()) throw new Error("replay failed");
  await p.getByRole("slider", { name: "Recording timeline" }).waitFor({ timeout: 3000 });
  await p.getByRole("button", { name: /red scores/ }).first().click();
});
await check("quadruped: episode picker and deep link", async (p) => {
  await p.goto(base + "/quadruped/?rec=diag9-position-policy", { waitUntil: "networkidle" });
  const sel = await p.getByRole("combobox", { name: "Recording" }).inputValue();
  if (sel !== "diag9-position-policy") throw new Error("rec=" + sel);
  await p.getByRole("combobox", { name: "Recording" }).selectOption("pilot2-velocity-it32500");
  await p.waitForTimeout(300);
  if (!p.url().includes("rec=pilot2-velocity-it32500")) throw new Error("url not updated");
});
await check("old quadruped leaderboard URL redirects", async (p) => {
  await p.goto(base + "/leaderboard/quadruped/2v2/");
  await p.waitForURL(/\/quadruped\//, { timeout: 5000 });
});

await b.close();
const pass = results.filter((r) => r[1]).length;
for (const [n, ok, msg] of results) console.log(`${ok ? "PASS" : "FAIL"}  ${n}${msg ? "  — " + msg : ""}`);
console.log(`\nfunctional score: ${pass}/${results.length}`);
