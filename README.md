# Capillary

Short links with click counts, on your own domain. Written in [Blood](https://github.com/anomalyco/blood), it runs on Cloudflare's free plan.

![Overview](docs/overview.png)

| One link | On a phone |
| --- | --- |
| ![Link page](docs/link.png) | ![Phone](docs/phone.png) |

## What you get

- **Links:** your own name or a random one, a note, a last day, pause and resume, search. A rename keeps the visits.
- **Copy for LinkedIn, X, YouTube…:** each button copies the same link with its source on it, such as `go.example.com/artery?s=linkedin`, so you know which post sent the visit.
- **Counts:** visits, visitors and change against the time before, by source, campaign, content, medium, referrer, country, region, language, device, browser and system, with versions.
- **Bots kept apart:** link previews and crawlers are saved but hidden until you ask for them.
- **QR codes** as SVG.
- **An API** for everything the dashboard does.
- **No cookies for visitors, and no addresses saved.** A visitor is a code that changes every day and cannot be turned back.

## Set it up

You need a free Cloudflare account and Node 22 or later. You do not need Blood: the built files are in `dist/`.

```sh
git clone https://github.com/jondoescoding/capillary
cd capillary
npm install
npx wrangler login
npx wrangler deploy
npx wrangler secret put SITE_TOKEN   # 16 or more characters; the dashboard asks for it, and it is the API token
```

Open the address that `deploy` prints, with `/dashboard` at the end. A brand-new address can answer with errors for its first minute.

Or let Cloudflare copy the repo and deploy it:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/jondoescoding/capillary)

### Your domain and settings

Set these once. Later deploys keep them.

```sh
npx wrangler deploy --domain go.example.com --var HOME_URL:https://example.com --var LOCATION:enam
```

| Setting | Meaning |
| --- | --- |
| `--domain` | A name on a domain that Cloudflare already manages |
| `HOME_URL` | Where the bare domain goes. Empty opens the dashboard |
| `LOCATION` | Where the database lives: `wnam`, `enam`, `sam`, `weur`, `eeur`, `apac`, `oc`, `afr` or `me`. It counts only before the first use |

### Sign in with jons-auth

By default the dashboard asks for `SITE_TOKEN`. To use the same sign-in as your other apps on `*.jondoescoding.com`, deploy with the address of a [jons-auth](https://github.com/jondoescoding/jons-auth) service:

```sh
npx wrangler deploy --var AUTH_URL:https://auth.jondoescoding.com
```

Then add this site's address, such as `https://go.jondoescoding.com`, to `AUTH_APP_ORIGINS` on jons-auth and deploy it again. Visitors sign in on this site's own `/auth-ui/login`, with the passcode or Face ID that jons-auth knows. The session cookie is shared by every app on the parent domain. `SITE_TOKEN` is still the token for the API.

The dashboard keeps its own colours. The sign-in pages are jons-auth's.

### What the free plan holds

Cloudflare's free plan allows 100,000 requests and 100,000 written rows a day. One visit is one request and two rows, so that is about 50,000 visits a day. When the database does not answer, a link still opens from a spare copy if someone opened it nearby in the last day; that visit is not counted.

## Tags

A visit gets its source from the first of these that is there:

1. `utm_source` or the short `s` on the link
2. the app that opened it, such as LinkedIn's or Instagram's own browser
3. the site it came from
4. otherwise `direct`

`utm_campaign`, `utm_content` and `utm_medium` are saved too. Turn on "Pass tags on to the page" to hand the tags to the page the link opens, for the analytics on that page.

## What a visit saves

| Saved | Example |
| --- | --- |
| Time and link | |
| Visitor code, new every day | `3f9a…` |
| Source, campaign, content, medium | `linkedin`, `january`, `jan-8`, `social` |
| Referrer: host and full address, up to 500 characters | `https://blog.example/post?id=7` |
| Country, region and city, from Cloudflare | `JM`, `Saint Andrew`, `Kingston` |
| First language of the browser | `en-JM` |
| Device, browser and system, with versions | `Phone`, `Safari 26.1`, `iOS 26.1` |

The network address and the full browser description are not saved. City is saved but the dashboard does not show it.

- **Referrer:** most sites send only their host, so the full address is often just `https://www.linkedin.com/`. When a site does send more, it can hold private words, such as a search.
- **Versions:** browsers hide some of them. Windows 10 and 11 look the same, Chrome on Android usually hides the Android version, and Macs hide theirs. Capillary then saves nothing instead of a wrong number.

A new version of Capillary adds missing columns to your database by itself. Older visits stay, with those fields empty.

## API

Send `Authorization: Bearer <SITE_TOKEN>`.

| Request | Does |
| --- | --- |
| `GET /api/links` | All links |
| `POST /api/links` | Makes a link |
| `GET`, `PUT`, `DELETE /api/links/<name>` | Reads, replaces or deletes a link and its visits |
| `GET /api/links/<name>/qr.svg` | QR code |
| `GET /api/stats?range=30d&link=<name>&bots=1` | Counts for `24h`, `7d`, `30d`, `90d` or `1y`; `link` and `bots` are optional |

```sh
curl https://go.example.com/api/links -H "Authorization: Bearer $SITE_TOKEN" \
  -d '{"url":"https://github.com/you/project","slug":"project","note":"Launch post","until":"2027-01-31","pass_tags":false}'
```

Only `url` is needed. An error is `{"field":"slug","message":"Another link has this name."}`.

## How it works

```
visit ─▶ worker/index.js ─▶ edge/ (Blood) ─▶ SQL ─▶ database ─▶ edge/ (Blood) ─▶ redirect
```

| Folder | Holds |
| --- | --- |
| `core/` | Rules for links, tags, visitors, dates and the QR code |
| `edge/` | Routes, the API, SQL, and the first view of each page |
| `ui/` | The dashboard, which runs in the browser as WebAssembly |
| `entry/` | The two WebAssembly files |
| `worker/` | The JavaScript that Cloudflare needs: requests, sign-in codes and running the SQL |

The dashboard uses [blood-web](https://github.com/anomalyco/blood-web). The database is one SQLite [Durable Object](https://developers.cloudflare.com/durable-objects/), so there is nothing to create by hand. Finding a link and saving its visit are one transaction.

Two limits to know: charts use your time zone's offset of today for the whole span, so days before a clock change start an hour off. And Blood is an early language: its makers call it pre-alpha.

## Work on it

You need Docker. `./blood.sh` runs the pinned Blood 0.0.26 in a container.

```sh
npm run check                    # types, lint and Blood tests
npm run blood:build              # writes dist/
echo SITE_TOKEN=local-token-for-tests-0001 > .dev.vars
./tests/dev.sh                   # http://127.0.0.1:8799, always starts empty
npm run test:browser             # needs Chromium; BROWSER=/path/to/chromium if it is not in /usr/bin
```

To test sign-in against a real jons-auth, run it on `:4401` with `AUTH_BASE_URL=http://127.0.0.1:4401`, `AUTH_APP_ORIGINS=http://127.0.0.1:8797`, `OWNER_EMAIL=owner@test.local` and `OWNER_PASSWORD=testpass1`, then run `./tests/dev-auth.sh` on `:8797` and `node tests/auth.mjs`.

Commit `dist/` with the code it comes from.

## License

MIT. The OpenMono fonts in `assets/fonts` have the [SIL Open Font License](assets/fonts/OpenMono-OFL.txt). `dist` includes scripts from blood-web, also MIT ([notice](THIRD-PARTY.txt)).
