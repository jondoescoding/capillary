// Fills the local database with a year of made-up visits: node tests/seed.mjs [normal|worst]
import { DatabaseSync } from "node:sqlite";
import { readdirSync } from "node:fs";
const dir = new URL("../target/state/v3/do/capillary-Store/", import.meta.url).pathname;
const file = readdirSync(dir).find((f) => /^[0-9a-f]{64}\.sqlite$/.test(f));
const db = new DatabaseSync(dir + file);
db.exec("PRAGMA busy_timeout=5000");
const worst = process.argv[2] === "worst";
let r = 7; const rnd = () => (r = (r * 48271) % 2147483647) / 2147483647;
const pick = (list) => { let x = rnd() * list.reduce((n, [, w]) => n + w, 0); for (const [v, w] of list) if ((x -= w) < 0) return v; return list[0][0]; };
const now = Date.now(), day = 86400_000, long = "w".repeat(64);
const links = worst
  ? [[long, `https://example.com/${"unbroken".repeat(200)}`, ""], ["a", "https://a.co", "x"], ["note", "https://例え.jp/日本語/パス", "日本語のメモ 🎉 " + "Wide Words ".repeat(16)],
     ...Array.from({ length: 237 }, (_, i) => [`bulk-${i}`, `https://example.com/${i}`, ""])]
  : [["artery", "https://github.com/jondoescoding/artery", "January post"], ["prompts", "https://www.thepromptbank.xyz/prompts", ""], ["yt", "https://www.youtube.com/@jondoescoding", "Channel"],
     ["ice-cream", "https://www.thepromptbank.xyz/prompts/ice-cream-shoot", "Pin test"], ["site", "https://jondoescoding.com", ""], ["launch", "https://example.com/launch", ""]];
db.exec(`CREATE TABLE IF NOT EXISTS links (
  id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, url TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
  created INTEGER NOT NULL, expires INTEGER NOT NULL DEFAULT 0, paused INTEGER NOT NULL DEFAULT 0,
  pass_tags INTEGER NOT NULL DEFAULT 0, visits INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS clicks (
  ts INTEGER NOT NULL, n TEXT NOT NULL, link_id INTEGER NOT NULL, visitor TEXT NOT NULL, bot INTEGER NOT NULL,
  source TEXT NOT NULL, campaign TEXT NOT NULL, content TEXT NOT NULL, referrer TEXT NOT NULL,
  country TEXT NOT NULL, city TEXT NOT NULL, device TEXT NOT NULL, browser TEXT NOT NULL, system TEXT NOT NULL,
  PRIMARY KEY (ts, n)
) WITHOUT ROWID;`);
db.exec("BEGIN; DELETE FROM clicks; DELETE FROM links");
const addLink = db.prepare("INSERT INTO links(id,slug,url,note,created,expires,paused,visits) VALUES(?,?,?,?,?,?,?,0)");
links.forEach(([slug, url, note], i) => addLink.run(i + 1, slug, url, note, now - i * 9 * day - 1000, slug === "launch" ? now - day : 0, slug === "ice-cream" || slug === "a" ? 1 : 0));
const add = db.prepare("INSERT OR IGNORE INTO clicks VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
const total = worst ? 60000 : 9000;
for (let i = 0; i < total; i++) {
  const ago = 364 * day * rnd() ** (worst ? 1 : 2.2);
  const phone = rnd() < .6;
  add.run(Math.floor(now - ago), i.toString(16), worst ? pick([[1, 9], [2, 3], [3, 3], [4 + (i % 230), 5]]) : pick([[1, 40], [2, 25], [3, 12], [4, 9], [5, 6], [6, 2]]), `v${Math.floor(rnd() * total * .7)}`, rnd() < .12 ? 1 : 0,
    worst && rnd() < .5 ? pick([["x".repeat(100), 5], ["källa med mellanslag och åäö", 2], ["<b>bold</b>", 2]]) : pick([["linkedin", 45], ["x", 18], ["youtube", 14], ["direct", 12], ["github", 7], ["pinterest", 5], ["google", 4], ["reddit", 2]]),
    rnd() < .4 ? pick([["january", 5], ["artery-launch", 3], ["ice", 1]]) : "", rnd() < .4 ? (worst ? `item-${i % 80}` : pick([["jan-8", 5], ["carousel-2", 3], ["test3", 1]])) : "",
    pick([["www.linkedin.com", 5], ["", 5], ["t.co", 2], ["www.youtube.com", 1]]), pick([["JM", 40], ["US", 30], ["GB", 9], ["CA", 8], ["IN", 6], ["DE", 4], ["BA", 2], ["VC", 1]]), "",
    phone ? "Phone" : "Computer", pick([["Chrome", 5], ["In-app browser", 4], ["Safari", 3], ["Edge", 1]]), phone ? pick([["iOS", 3], ["Android", 2]]) : pick([["Windows", 3], ["macOS", 2]]));
}
db.exec("UPDATE links SET visits=(SELECT COUNT(*) FROM clicks WHERE link_id=links.id AND bot=0); COMMIT");
if (worst) db.exec("UPDATE links SET visits=123456789 WHERE id=1");
