// The part that must be JavaScript: it carries requests to the Blood code and runs what that asks for.
// Every decision (routes, redirects, checks, SQL) is in `edge/`.
import { DurableObject } from "cloudflare:workers";
import wasm from "../dist/server.wasm";
import build from "../dist/build.js";

const DAY = 86400_000;
const SESSION = 30 * DAY;
// How long a checked sign-in is kept, and the paths that belong to jons-auth.
const AUTH_CHECK_MS = 60_000;
const AUTH_PREFIXES = ["/api/auth/", "/auth-ui/"];
const sessionCache = new Map();
const BODY_MAX = 16 * 1024;
const enc = new TextEncoder();
const dec = new TextDecoder();

// ── Blood ────────────────────────────────────────────────────────────────────

let blood = null;

function call(message) {
  blood ??= new WebAssembly.Instance(wasm).exports;
  const ex = blood;
  const input = enc.encode(JSON.stringify(message));
  try {
    const inPtr = ex.blood_alloc(input.length, 16) >>> 0;
    new Uint8Array(ex.memory.buffer, inPtr, input.length).set(input);
    let cap = 32768;
    for (;;) {
      const outPtr = ex.blood_alloc(cap, 16) >>> 0;
      const need = Number(ex.cap_call(inPtr, input.length, outPtr, cap));
      if (need <= cap) {
        const text = dec.decode(new Uint8Array(ex.memory.buffer, outPtr, need));
        ex.blood_free(outPtr, cap);
        ex.blood_free(inPtr, input.length);
        return JSON.parse(text);
      }
      ex.blood_free(outPtr, cap);
      cap = need;
    }
  } catch (e) {
    // A trap can leave the memory half changed, so the next request starts clean.
    blood = null;
    throw e;
  }
}

// ── Database ─────────────────────────────────────────────────────────────────

export class Store extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    const schema = call({ step: "schema" });
    sql.exec(schema.body);
    const have = new Set(sql.exec("SELECT name FROM pragma_table_info('clicks')").raw().toArray().flat());
    for (const add of schema.queries) if (!have.has(add.args[0])) sql.exec(add.sql);
  }

  /** Runs all queries or none, and returns the first cell of each. */
  run(queries) {
    return this.ctx.storage.transactionSync(() =>
      queries.map((q) => {
        const row = this.ctx.storage.sql.exec(q.sql, ...q.args).raw().toArray()[0];
        return row?.[0] == null ? "" : String(row[0]);
      }));
  }
}

const store = (env) => env.STORE.get(env.STORE.idFromName("main"), env.LOCATION ? { locationHint: env.LOCATION } : undefined);

// ── Who asks ─────────────────────────────────────────────────────────────────

const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function sign(env, text) {
  const key = await crypto.subtle.importKey("raw", enc.encode(env.SITE_TOKEN), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
}

/** Compares signatures of both, so the time it takes says nothing about the token. */
async function same(env, a, b) {
  const [x, y] = await Promise.all([sign(env, `same:${a}`), sign(env, `same:${b}`)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

function cookie(value, url, seconds) {
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return `capillary=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${secure}`;
}

/// The jons-auth cookies a request carries: `jons.*` here, `__Secure-jons.*` in production.
function authCookies(cookie) {
  return (cookie ?? "").split(";").map((p) => p.trim()).filter((p) => p.startsWith("jons.") || p.startsWith("__Secure-jons.")).join("; ");
}

/// Asks jons-auth if a session cookie is live. Like jons-auth's own gate, the answer is kept for a minute
/// for each token. A refreshed cookie from jons-auth goes back to the browser.
async function jonsSession(request, env) {
  const cookie = authCookies(request.headers.get("cookie"));
  const [, token] = /(?:^|;\s*)(?:__Secure-)?jons\.session_token=([^;]+)/.exec(cookie) ?? [];
  if (!token) return { ok: false, setCookie: [] };
  const hit = sessionCache.get(token);
  if (hit && hit.until > Date.now()) return { ok: true, setCookie: [] };
  try {
    const res = await fetch(`${env.AUTH_URL.replace(/\/+$/, "")}/api/auth/get-session`, { headers: { cookie, accept: "application/json" } });
    if (!res.ok) return { ok: false, setCookie: [] };
    const body = await res.json();
    if (!body?.user) {
      sessionCache.delete(token);
      return { ok: false, setCookie: [] };
    }
    sessionCache.set(token, { until: Date.now() + AUTH_CHECK_MS });
    if (sessionCache.size > 500) sessionCache.delete(sessionCache.keys().next().value);
    return { ok: true, setCookie: res.headers.getSetCookie() };
  } catch (e) {
    return { ok: false, setCookie: [] };
  }
}

async function signedIn(request, env, now) {
  const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "");
  if (bearer) {
    const ok = await same(env, bearer[1], env.SITE_TOKEN);
    return { signed_in: ok, by_token: ok, setCookie: [] };
  }
  if (env.AUTH_URL) {
    const session = await jonsSession(request, env);
    return { signed_in: session.ok, by_token: false, setCookie: session.setCookie };
  }
  const [, until, mark] = /(?:^|; )capillary=(\d+)\.([0-9a-f]{64})/.exec(request.headers.get("cookie") ?? "") ?? [];
  const ok = !!until && Number(until) > now && await same(env, mark, await sign(env, `session:${until}`));
  return { signed_in: ok, by_token: false, setCookie: [] };
}

/** Minutes east of UTC at a place, such as -300 for America/Jamaica. */
function minutesEast(zone, now) {
  if (!zone) return 0;
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
      timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
    }).formatToParts(now).map((x) => [x.type, Number(x.value)]));
    return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - now) / 60_000);
  } catch {
    return 0;
  }
}

async function describe(request, env, url, now) {
  const h = request.headers;
  const closed = url.pathname.startsWith("/api/") || url.pathname.startsWith("/dashboard");
  const who = closed ? await signedIn(request, env, now) : { signed_in: false, by_token: false, setCookie: [] };
  const agent = h.get("user-agent") ?? "";
  const day = Math.floor(now / DAY);
  let body = "";
  if (closed && request.body && request.method !== "GET" && request.method !== "HEAD") {
    const raw = await request.arrayBuffer();
    if (raw.byteLength > BODY_MAX) return null;
    body = dec.decode(raw);
  }
  const ask = {
    method: request.method,
    path: url.pathname,
    query: url.search.slice(1),
    host: url.host,
    origin: h.get("origin") ?? "",
    fetch_site: h.get("sec-fetch-site") ?? "",
    purpose: h.get("sec-purpose") ?? h.get("purpose") ?? "",
    referrer: h.get("referer") ?? "",
    agent,
    country: request.cf?.country ?? "",
    city: request.cf?.city ?? "",
    region: request.cf?.region ?? "",
    languages: h.get("accept-language") ?? "",
    tz: closed ? minutesEast(request.cf?.timezone, now) : 0,
    now,
    random: hex(crypto.getRandomValues(new Uint8Array(12))),
    // No address is stored: this code cannot be turned back, and it is new every day.
    visitor: closed ? "" : (await sign(env, `visitor:${day}:${h.get("cf-connecting-ip") ?? ""}:${agent}`)).slice(0, 16),
    ...who,
    body,
    build,
    home: env.HOME_URL ?? "",
    auth: Boolean(env.AUTH_URL),
  };
  return { ask, setCookie: who.setCookie };
}

// ── Sign in and out ──────────────────────────────────────────────────────────

const problem = (status, message) => Response.json({ field: "", message }, { status });

async function session(request, env, url, now) {
  if (request.method !== "POST") return problem(405, "Use POST here.");
  // Browsers always send Origin with a POST, so another site cannot sign anyone in or out.
  if (request.headers.get("origin") !== url.origin) return problem(403, "This request came from another site.");
  const isForm = (request.headers.get("content-type") ?? "").startsWith("application/x-www-form-urlencoded");
  const done = (value, seconds) => new Response(null, {
    status: isForm ? 303 : 204,
    headers: { "set-cookie": cookie(value, url, seconds), ...(isForm && { location: "/dashboard" }) },
  });
  if (url.pathname === "/api/logout") return done("", 0);
  const text = (await request.text()).slice(0, 1000);
  const token = (isForm ? new URLSearchParams(text).get("token") ?? "" : text).trim();
  if (!await same(env, token, env.SITE_TOKEN)) return isForm ? done("", 0) : problem(401, "That is not the site token.");
  const until = now + SESSION;
  return done(`${until}.${await sign(env, `session:${until}`)}`, SESSION / 1000);
}

// ── Requests ─────────────────────────────────────────────────────────────────

const PAGE_RULES = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; style-src-attr 'unsafe-inline'; "
  + "img-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

function respond(action, method) {
  const headers = new Headers({ "cache-control": "no-store", "x-content-type-options": "nosniff" });
  if (action.location) {
    // A header holds plain ASCII only, so other letters are written the way browsers write them.
    headers.set("location", action.location.startsWith("/") ? action.location : new URL(action.location).href);
  }
  if (action.kind) headers.set("content-type", action.kind);
  if (action.kind.startsWith("text/html")) {
    headers.set("content-security-policy", PAGE_RULES);
    headers.set("referrer-policy", "same-origin");
  }
  const bare = method === "HEAD" || action.status === 204 || !action.kind;
  return new Response(bare ? null : action.body, { status: action.status, headers });
}

/** Passes a jons-auth request on from this site's own address, so sign-in runs on this origin. */
async function proxyAuth(request, env, url, log) {
  const target = new URL(url.pathname + url.search, env.AUTH_URL);
  const headers = new Headers();
  for (const name of ["cookie", "origin", "content-type", "user-agent", "accept", "referer"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) headers.set("x-forwarded-for", ip);
  // jons-auth's sign-out asks for an Origin, which browsers send with a form but not with a link.
  if (url.pathname === "/auth-ui/logout" && !headers.has("origin")) headers.set("origin", url.origin);
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const res = await fetch(target, { method: request.method, headers, body: hasBody ? await request.arrayBuffer() : null, redirect: "manual" });
  const out = new Headers();
  for (const [name, value] of res.headers) {
    if (!["set-cookie", "content-encoding", "content-length", "transfer-encoding", "connection"].includes(name)) out.set(name, value);
  }
  for (const cookie of res.headers.getSetCookie()) out.append("set-cookie", cookie);
  // A sign-in, sign-out or change of passkey can change what a cookie means.
  sessionCache.clear();
  log.event = "auth";
  return new Response(request.method === "HEAD" ? null : res.body, { status: res.status, headers: out });
}

/**
 * Runs the queries. For up to a minute after a deploy, this new code can meet a database object that still runs the
 * old code and has not added the new columns. Then they are added from here, and the queries run once more.
 */
async function run(env, queries, log) {
  try {
    return await store(env).run(queries);
  } catch (e) {
    if (!/no (such column|column named)/.test(String(e?.message))) throw e;
    log.upgraded = true;
    for (const { sql } of call({ step: "schema" }).queries) {
      await store(env).run([{ sql, args: [] }]).catch((x) => { if (!/duplicate column/.test(String(x?.message))) throw x; });
    }
    return store(env).run(queries);
  }
}

const spareKey = (url, name) => new Request(`${url.origin}/_spare/${name}`);

/** Asks the database. A short link still opens from its spare copy when the database does not answer; that visit is not counted. */
async function results(action, env, ctx, url, log) {
  try {
    const cells = await run(env, action.queries, log);
    if (action.spare && cells[0]) {
      ctx.waitUntil(caches.default.put(spareKey(url, action.spare), new Response(cells[0], { headers: { "cache-control": "max-age=86400" } })).catch(() => {}));
    }
    return cells;
  } catch (e) {
    log.error = String(e?.message ?? e);
    const spare = action.spare && await caches.default.match(spareKey(url, action.spare)).catch(() => null);
    if (!spare) throw e;
    log.spare = true;
    return [await spare.text()];
  }
}

async function serve(request, env, ctx, url, now, log) {
  if (!env.SITE_TOKEN || env.SITE_TOKEN.length < 16) {
    log.event = "no_token";
    return new Response("Set SITE_TOKEN to 16 or more characters: npx wrangler secret put SITE_TOKEN\n", { status: 503 });
  }
  if (env.AUTH_URL && AUTH_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
    return proxyAuth(request, env, url, log);
  }
  if (!env.AUTH_URL && (url.pathname === "/api/login" || url.pathname === "/api/logout")) {
    log.event = url.pathname.slice(5);
    return session(request, env, url, now);
  }
  const described = await describe(request, env, url, now);
  if (!described) {
    log.event = "too_big";
    return problem(413, "That is too much to send.");
  }
  const ask = described.ask;
  let action = call({ step: "handle", ask });
  if (action.queries.length > 0) {
    log.event = action.event;
    action = call({ step: "answer", ask, results: await results(action, env, ctx, url, log) });
  }
  log.event = action.event;
  const response = respond(action, request.method);
  for (const cookie of described.setCookie) response.headers.append("set-cookie", cookie);
  return response;
}

export default {
  async fetch(request, env, ctx) {
    const now = Date.now();
    const url = new URL(request.url);
    // One line per request, without the visitor's address.
    const log = { service: "capillary", build, method: request.method, path: url.pathname, country: request.cf?.country ?? "", event: "" };
    let response;
    try {
      response = await serve(request, env, ctx, url, now, log);
    } catch (e) {
      log.error ??= String(e?.stack ?? e);
      response = url.pathname.startsWith("/api/") ? problem(500, "That did not work. Try again.") : new Response("This link did not load. Try again.\n", { status: 500 });
    }
    log.status = response.status;
    log.ms = Date.now() - now;
    (log.status >= 500 || log.error ? console.error : console.log)(JSON.stringify(log));
    return response;
  },
};
