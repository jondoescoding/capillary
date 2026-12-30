// Sign-in through jons-auth: start a local jons-auth on :4401 and ./tests/dev-auth.sh, then node tests/auth.mjs
import assert from "node:assert/strict";
import * as pw from "playwright-core";

const SITE = process.env.SITE ?? "http://127.0.0.1:8797";
const PASSCODE = process.env.PASSCODE ?? "testpass1";
const TOKEN = process.env.SITE_TOKEN ?? "local-token-for-tests-0001";
const browser = await pw.chromium.launch({ headless: true, executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium" });
const errors = [];

async function signIn(p, from) {
  await p.goto(SITE + from);
  await p.getByRole("heading", { name: "Sign in" }).waitFor();
  assert.match(p.url(), /\/auth-ui\/login\?next=%2F/);
  await p.locator("#passcode").fill(PASSCODE);
  await p.locator("#go").click();
  // The first passcode sign-in offers Face ID; skip it.
  await p.waitForFunction(() => !location.pathname.startsWith("/auth-ui/") || location.pathname === "/auth-ui/account", null, { timeout: 10000 });
  if (new URL(p.url()).pathname === "/auth-ui/account") await p.locator("#continue").click();
  await p.waitForFunction(() => !location.pathname.startsWith("/auth-ui/"), null, { timeout: 10000 });
}

const tests = {
  async "a signed-out dashboard goes to jons-auth on this site, then comes back"() {
    const p = await browser.newPage();
    p.on("pageerror", (e) => errors.push(e.message));
    await signIn(p, "/dashboard/links");
    assert.equal(new URL(p.url()).pathname, "/dashboard/links");
    await p.getByRole("heading", { name: "Links" }).waitFor();
    await p.waitForSelector("[data-bw-hydrated]");
    assert.equal(await p.getByLabel("Site token").count(), 0);
    assert.equal(await p.getByRole("link", { name: "Sign out" }).getAttribute("href"), "/auth-ui/logout");
    // Same-origin API with the shared cookie, and the session endpoint through the proxy.
    const api = await p.evaluate(async () => (await fetch("/api/links")).status);
    assert.equal(api, 200);
    const session = await p.evaluate(async () => (await (await fetch("/api/auth/get-session")).json())?.user?.email);
    assert.equal(session, "owner@test.local");
    // Log out: the link is a full page load to jons-auth's logout.
    await p.getByRole("link", { name: "Sign out" }).click();
    await p.getByRole("heading", { name: "Sign in" }).waitFor();
    assert.match(p.url(), /\/auth-ui\/login/);
    assert.equal((await p.evaluate(async () => (await fetch("/api/links")).status)), 401);
    await p.context().close();
  },
  async "a wrong passcode is refused"() {
    const p = await browser.newPage();
    await p.goto(SITE + "/dashboard");
    await p.locator("#passcode").fill("not-it");
    await p.locator("#go").click();
    await p.getByText("Wrong passcode.").waitFor();
    assert.match(p.url(), /\/auth-ui\/login/);
    await p.context().close();
  },
  async "no cookie means no dashboard and no API"() {
    const dash = await fetch(SITE + "/dashboard?x=1", { redirect: "manual" });
    assert.equal(dash.status, 302);
    assert.equal(dash.headers.get("location"), "/auth-ui/login?next=%2Fdashboard%3Fx%3D1");
    assert.equal((await fetch(SITE + "/api/links")).status, 401);
    assert.equal((await fetch(SITE + "/api/links", { headers: { cookie: "__Secure-jons.session_token=forged" } })).status, 401);
    // The page still answers with HTML to a signed-in reader, and the Bearer token still works for scripts.
    assert.equal((await fetch(SITE + "/api/links", { headers: { authorization: `Bearer ${TOKEN}` } })).status, 200);
  },
};

let failed = 0;
for (const [name, run] of Object.entries(tests)) {
  try {
    await run();
    assert.deepEqual(errors, []);
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n${e.stack}`);
  }
  errors.length = 0;
}
await browser.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
