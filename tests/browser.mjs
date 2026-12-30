// Browser tests against a local server: ./tests/dev.sh in one terminal, then node tests/browser.mjs [chromium|webkit]
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { readdirSync } from "node:fs";
import assert from "node:assert/strict";
import * as pw from "playwright-core";
import jsQR from "jsqr";

const SITE = process.env.SITE ?? "http://127.0.0.1:8799";
const HOST = new URL(SITE).host;
const TOKEN = process.env.SITE_TOKEN ?? "local-token-for-tests-0001";
const engine = process.argv[2] ?? "chromium";
const CHROME = { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36" };
const auth = { authorization: `Bearer ${TOKEN}` };
const seed = (kind) => execFileSync("node", [new URL("seed.mjs", import.meta.url).pathname, kind], { stdio: ["ignore", "ignore", "pipe"] });
const api = async (path, method = "GET", body) => {
  const r = await fetch(`${SITE}/api/${path}`, { method, headers: auth, body: body && JSON.stringify(body) });
  return { status: r.status, body: r.status === 204 ? null : await r.json() };
};
const open = (path, headers = {}) => fetch(SITE + path, { redirect: "manual", headers: { ...CHROME, ...headers } });

const launch = { headless: true, executablePath: process.env.BROWSER ?? (engine === "chromium" ? "/usr/bin/chromium" : undefined) };
const browser = await pw[engine].launch(launch);
const errors = [];
const wanted = /status of (401|409|422|500)/;

async function page(width = 1280, signIn = true) {
  const phone = width < 700;
  const context = await browser.newContext({ viewport: { width, height: phone ? 800 : 900 }, hasTouch: phone, isMobile: phone });
  await context.addInitScript(() => {
    window.shifts = [];
    if (PerformanceObserver.supportedEntryTypes.includes("layout-shift")) {
      new PerformanceObserver((list) => { for (const e of list.getEntries()) if (!e.hadRecentInput) window.shifts.push([e.value, ...e.sources.map((s) => s.node?.className || s.node?.nodeName)]); })
        .observe({ type: "layout-shift", buffered: true });
    }
  });
  if (signIn) {
    const r = await context.request.post(`${SITE}/api/login`, { data: TOKEN, headers: { origin: SITE, "content-type": "text/plain" } });
    assert.equal(r.status(), 204);
  }
  const p = await context.newPage();
  p.on("console", (m) => { if (m.type() === "error" && !wanted.test(m.text())) errors.push(m.text()); });
  p.on("pageerror", (e) => errors.push(e.message));
  return p;
}
const ready = (p) => p.waitForFunction(() => document.querySelector("[data-bw-hydrated]") && !document.querySelector("[aria-busy=true]"));
const visit = async (p, path) => { await p.goto(SITE + path); await ready(p); };
const wide = (p) => p.evaluate(() => {
  const w = document.documentElement.clientWidth;
  return [...document.querySelectorAll("body *")].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > w + 1 || r.left < -1) && getComputedStyle(e).position !== "fixed"; })
    .filter((e) => { for (let x = e.parentElement; x; x = x.parentElement) if (getComputedStyle(x).overflowX !== "visible") return false; return true; })
    .map((e) => `${e.tagName}.${e.className?.baseVal ?? e.className}`).slice(0, 5);
});

const tests = {
  async "sign in refuses a wrong token and keeps the right one"() {
    const p = await page(1280, false);
    await p.goto(`${SITE}/dashboard/links`);
    await p.waitForSelector("[data-bw-hydrated]");
    await p.getByLabel("Site token").fill("wrong");
    await p.keyboard.press("Enter");
    await p.getByText("That is not the site token.").waitFor();
    await p.getByLabel("Site token").fill(TOKEN);
    await p.keyboard.press("Enter");
    await p.getByRole("heading", { name: "Links" }).waitFor();
    await p.reload();
    await ready(p);
    await p.getByRole("button", { name: "Sign out" }).click();
    await p.getByLabel("Site token").waitFor();
    assert.equal((await p.context().request.get(`${SITE}/api/links`)).status(), 401);
  },
  async "sign in works before the WebAssembly arrives"() {
    const p = await page(1280, false);
    await p.route("**/*.wasm", (r) => r.abort());
    await p.route("**/*.js", (r) => r.abort());
    await p.goto(`${SITE}/dashboard`);
    await p.getByLabel("Site token").fill(TOKEN);
    await p.keyboard.press("Enter");
    await p.getByRole("link", { name: "Overview" }).waitFor();
    errors.length = 0;
  },
  async "make, find, rename, pause and delete a link"() {
    const p = await page(390);
    await visit(p, "/dashboard/links");
    await p.getByRole("button", { name: "New link" }).click();
    assert.equal(await p.evaluate(() => document.activeElement.name), "url");
    await p.getByLabel("Goes to").first().fill(HOST + "/x");
    await p.getByRole("button", { name: "Save" }).click();
    await p.locator(".problem:not(:empty)").waitFor();
    await p.getByLabel("Goes to").first().fill("example.com/page?a=1");
    await p.locator("[name=slug]").fill("artery");
    await p.getByRole("button", { name: "Save" }).click();
    await p.getByText("Another link has this name.").waitFor();
    await p.locator("[name=slug]").fill("New-One");
    await p.locator("[name=note]").fill("From a test");
    await p.getByRole("button", { name: "Save" }).click();
    await p.getByRole("heading", { name: "/new-one" }).waitFor();
    assert.equal(new URL(p.url()).pathname, "/dashboard/links/new-one");
    assert.equal((await open("/new-one?s=x")).headers.get("location"), "https://example.com/page?a=1");

    await p.getByRole("button", { name: "Edit", exact: true }).click();
    await p.locator("[name=slug]").fill("renamed");
    await p.getByRole("button", { name: "Save" }).click();
    await p.getByRole("heading", { name: "/renamed" }).waitFor();
    assert.equal((await open("/new-one")).status, 404);
    assert.equal((await api("stats?range=24h&link=renamed")).body.visits, 1);

    await ready(p);
    await p.getByRole("button", { name: "Pause" }).click();
    await p.getByRole("button", { name: "Resume" }).waitFor();
    assert.equal((await open("/renamed")).status, 410);
    await p.getByRole("button", { name: "Resume" }).click();
    await p.getByRole("button", { name: "Pause" }).waitFor();
    assert.equal((await open("/renamed")).status, 302);

    await p.getByRole("button", { name: "Delete" }).click();
    assert.equal(await p.evaluate(() => document.activeElement.textContent), "Keep");
    await p.keyboard.press("Escape");
    await p.getByRole("dialog").waitFor({ state: "detached" });
    await p.getByRole("button", { name: "Delete" }).click();
    await p.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
    await p.getByRole("heading", { name: "Links" }).waitFor();
    await p.getByText("/renamed").waitFor({ state: "detached" });
    assert.equal((await open("/renamed")).status, 404);
  },
  async "search, order, and back"() {
    const p = await page();
    await visit(p, "/dashboard/links");
    await p.getByLabel("Search links").fill("CHANNEL");
    assert.deepEqual(await p.locator(".slug a").allTextContents(), ["/yt"]);
    await p.getByLabel("Search links").fill("zzz");
    await p.getByText("No link matches").waitFor();
    await p.getByLabel("Search links").fill("");
    await p.getByRole("button", { name: "Most visits" }).click();
    assert.equal(await p.locator(".slug a").first().textContent(), "/artery");
    await p.locator(".slug a").first().click();
    await p.getByRole("heading", { name: "/artery" }).waitFor();
    await p.goBack();
    await p.getByRole("heading", { name: "Links" }).waitFor();
    await p.goto(`${SITE}/dashboard/links/not-there`);
    await p.getByText("There is no link with this name").waitFor();
  },
  async "the numbers follow the range, the bots switch and the arrow keys"() {
    const p = await page();
    await visit(p, "/dashboard");
    const value = () => p.locator(".value").first().textContent();
    for (const range of ["24h", "7d", "90d", "1y", "30d"]) {
      await p.getByText(range, { exact: true }).click();
      await ready(p);
      const real = (await api(`stats?range=${range}`)).body;
      assert.equal(await value(), real.visits.toLocaleString("en-US"));
      assert.equal(real.series.reduce((a, b) => a + b, 0), real.visits);
      assert.equal(await p.locator(".col").count(), real.series.length);
    }
    const before = await value();
    await p.getByText("Bots").click();
    await p.waitForFunction((b) => document.querySelector(".value").textContent !== b, before);
    await ready(p);
    await p.locator(".bars").focus();
    const day = await p.locator(".readout span").textContent();
    await p.keyboard.press("ArrowLeft");
    await p.waitForFunction((d) => document.querySelector(".readout span").textContent !== d, day);
    await p.locator(".list", { hasText: "Countries" }).getByRole("button", { name: "All: Countries" }).click();
    await p.getByRole("dialog").getByText("Bosnia").waitFor();
    await p.keyboard.press("Escape");
    await p.getByRole("dialog").waitFor({ state: "detached" });
  },
  async "copies carry their source"() {
    if (engine !== "chromium") return;
    const p = await page(390);
    await p.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: SITE });
    await visit(p, "/dashboard/links/artery");
    const button = p.getByLabel("Copy for LinkedIn");
    const size = await button.boundingBox();
    await button.click();
    await p.getByText("Copied").waitFor();
    assert.deepEqual(await button.boundingBox(), size);
    assert.equal(await p.evaluate(() => navigator.clipboard.readText()), `https://${HOST}/artery?s=linkedin`);
  },
  async "the QR code reads back"() {
    const p = await page();
    for (const slug of ["artery", "y".repeat(64)]) {
      const svg = await (await fetch(`${SITE}/api/links/${slug}/qr.svg`, { headers: auth })).text();
      const picture = await p.evaluate(async (svg) => {
        const img = new Image();
        img.src = "data:image/svg+xml," + encodeURIComponent(svg);
        await img.decode();
        const c = Object.assign(document.createElement("canvas"), { width: 400, height: 400 });
        const x = c.getContext("2d");
        x.drawImage(img, 0, 0, 400, 400);
        return [...x.getImageData(0, 0, 400, 400).data];
      }, svg);
      assert.equal(jsQR(new Uint8ClampedArray(picture), 400, 400)?.data, `https://${HOST}/${slug}`);
    }
  },
  async "nothing moves while a page loads"() {
    for (const width of [390, 1280]) {
      const p = await page(width);
      await p.route("**/*", async (r) => { await new Promise((ok) => setTimeout(ok, /api|woff2|wasm/.test(r.request().url()) ? 500 : 20)); await r.continue(); });
      for (const path of ["/dashboard", "/dashboard/links", "/dashboard/links/artery"]) {
        await visit(p, path);
        await p.waitForTimeout(700);
        assert.deepEqual(await p.evaluate(() => window.shifts), [], `${path} at ${width}`);
      }
    }
  },
  async "a failed load can be tried again"() {
    const p = await page();
    let down = true;
    await p.route("**/api/stats*", (r) => down ? r.fulfill({ status: 500, body: "{}" }) : r.continue());
    await p.goto(`${SITE}/dashboard`);
    await p.getByText("The numbers did not load").waitFor();
    down = false;
    await p.getByRole("button", { name: "Try again" }).click();
    await p.locator(".row").first().waitFor();
  },
  async "names can be read to their end"() {
    const cut = (p, list) => p.locator(list).evaluateAll((all) => all.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent));
    seed("normal");
    const p = await page(375);
    await visit(p, "/dashboard");
    assert.deepEqual(await cut(p, ".lists .what"), []);
    seed("worst");
    for (const width of [320, 1280]) {
      const q = await page(width);
      await visit(q, "/dashboard");
      await q.getByRole("button", { name: "All: Referrer pages" }).click();
      await q.locator(".full .row").first().waitFor();
      assert.deepEqual(await cut(q, ".full .what"), []);
      assert.deepEqual(await wide(q), []);
    }
    seed("normal");
  },
  async "worst data stays inside the page"() {
    seed("worst");
    const long = "w".repeat(64);
    for (const width of [320, 390, 768, 1280]) {
      const p = await page(width);
      for (const path of ["/dashboard", "/dashboard/links", `/dashboard/links/${long}`, "/dashboard/links/note"]) {
        await visit(p, path);
        assert.deepEqual(await wide(p), [], `${path} at ${width}`);
        assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${path} at ${width}`);
        if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/worst-${width}-${path.split("/").pop().slice(0, 8)}.png` });
      }
      await p.getByRole("button", { name: "Edit", exact: true }).click();
      assert.deepEqual(await wide(p), [], `dialog at ${width}`);
      await p.keyboard.press("Escape");
    }
    const p = await page(390);
    await visit(p, "/dashboard/links");
    assert.equal(await p.locator(".link").count(), 100);
    await p.getByRole("button", { name: "Show all 240" }).click();
    assert.equal(await p.locator(".link").count(), 240);
    assert.equal((await open("/note")).headers.get("location"), "https://xn--r8jz45g.jp/%E6%97%A5%E6%9C%AC%E8%AA%9E/%E3%83%91%E3%82%B9");
    seed("normal");
  },
  async "a database without the new columns gets them, and no visit is lost"() {
    const dir = new URL("../target/state/v3/do/capillary-Store/", import.meta.url).pathname;
    const db = new DatabaseSync(dir + readdirSync(dir).find((f) => /^[0-9a-f]{64}\.sqlite$/.test(f)));
    db.exec("PRAGMA busy_timeout=5000; ALTER TABLE clicks DROP COLUMN medium; ALTER TABLE clicks DROP COLUMN system_version");
    const count = async () => (await api("stats?range=24h&link=artery&bots=1")).body;
    db.close();
    const r = await open("/artery?utm_medium=upgrade-test");
    assert.equal(r.status, 302);
    assert.equal((await count()).medium.find((m) => m.name === "upgrade-test")?.visits, 1);
    seed("normal");
  },
  async "hostile requests are refused"() {
    assert.equal((await fetch(`${SITE}/api/links`)).status, 401);
    assert.equal((await fetch(`${SITE}/api/links`, { headers: { authorization: "Bearer x" } })).status, 401);
    assert.equal((await fetch(`${SITE}/api/links`, { headers: { cookie: `capillary=9999999999999.${"0".repeat(64)}` } })).status, 401);
    assert.equal((await fetch(`${SITE}/api/login`, { method: "POST", body: TOKEN, headers: { origin: "https://evil.example" } })).status, 403);
    assert.equal((await fetch(`${SITE}/api/links`, { method: "POST", headers: auth, body: "x".repeat(20000) })).status, 413);
    assert.equal((await api("links", "POST", { url: "javascript:alert(1)" })).status, 422);
    assert.equal((await api("links", "POST", { url: "https://a.example/\r\nset-cookie:x=1", slug: "crlf" })).status, 422);
    for (const path of ["/' OR 1=1--", "/%27", "/../../etc/passwd", "/%ff", "/_spare/artery", `/${"a".repeat(5000)}`]) assert.equal((await open(path)).status, 404, path);
    const visits = (await api("stats?range=24h&link=artery&bots=1")).body.visits;
    await fetch(`${SITE}/artery`, { method: "HEAD", redirect: "manual" });
    assert.equal((await api("stats?range=24h&link=artery&bots=1")).body.visits, visits);
    await open(`/artery?s=${"%3Cscript%3E".repeat(50)}`, { referer: "not a url", "user-agent": "'; DROP TABLE clicks;--".repeat(20) });
    assert.equal((await api("stats?range=24h&link=artery&bots=1")).body.visits, visits + 1);
  },
};

seed("normal");
let failed = 0;
for (const [name, run] of Object.entries(tests)) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) continue;
  const at = Date.now();
  try {
    await run();
    assert.deepEqual(errors, []);
    console.log(`ok   ${name} (${Date.now() - at} ms)`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n${e.stack}`);
  }
  errors.length = 0;
  for (const c of browser.contexts()) await c.close();
}
await browser.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
