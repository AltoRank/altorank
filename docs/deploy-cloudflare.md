# AltoRank on Cloudflare

There are two ways to run `apps/web` there, and one of them carries the whole
product.

- **One container behind a Worker** (`/cloudflare`): the same image that
  `docker/Dockerfile` builds for self-hosting. Use this one: `app.altorank.co`
  has run this way since 2026-12-30. It has its own section below.
- **Inside a Worker**, with `@opennextjs/cloudflare`
  (`apps/web/wrangler.jsonc`): an experiment of 2026-09-05. Pages, middleware
  and API routes work, the product does not. See "Why not inside a Worker",
  then the evidence.

**Postgres, auth and file storage** stay on Supabase either way. Cloudflare has
no Postgres and no authentication service for end users. D1 is SQLite and
cannot run a single one of the migrations; Hyperdrive pools a Postgres you host
somewhere else. Supabase runs either hosted or as its own Docker stack on a VM.
Replacing it is sized honestly below, and the size is "a rewrite of the data
layer", not "a weekend".

**The marketing site** runs on Cloudflare Pages from its own repository
(`AltoRank/altorank-marketing`). Nothing to do here.

## One container behind a Worker

The app runs in one [Cloudflare Container](https://developers.cloudflare.com/containers/).
In front of it, `cloudflare/worker.mjs` does what Vercel did around the app, and a
little more:

- it passes on who is calling (an IPv6 visitor counts by network) and accepts
  https only;
- it corrects redirects that a route handler built from `request.url`. Outside
  Vercel the standalone server sees its own address there, so every emailed
  link and the Google consent would end at `https://0.0.0.0:3000`;
- it keeps the hashed files under `/_next/static` in Cloudflare's cache, and for an
  hour the documents that tell an AI assistant where to sign in;
- it answers a call to `/api/mcp` that brings no key: sign in first. The app would say
  the same, and is not asked, however often an assistant comes back;
- it starts the fourteen jobs of `vercel.json`, on the same schedules;
- it moves visitors to a new version once that version answers;
- it sends a mail when the app does not answer ([below](#when-the-app-does-not-answer)).

### Deploy it

It needs:

- a Cloudflare account on the Workers Paid plan, which Containers ask for, with your
  domain as an active zone in it;
- Docker, running. Cloudflare runs containers on amd64, so build on such a machine: on
  an Apple or ARM one the build is emulated and takes many times as long;
- Node 22;
- the database: [deploy.md](deploy.md#supabase-project-setup) up to the sign-in addresses.

```
npx wrangler login     # or CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the shell; the token
                       # needs the template "Edit Cloudflare Workers" and Account > Containers > Edit
export NEXT_PUBLIC_SUPABASE_URL=… NEXT_PUBLIC_SUPABASE_ANON_KEY=… NEXT_PUBLIC_APP_URL=https://app.altorank.co
node cloudflare/deploy.mjs --secrets-file settings.json     # the first time
node cloudflare/deploy.mjs                                  # from then on
```

It builds from the checkout it is in and refuses uncommitted changes. For the hosted
app that is an up-to-date `main`.

1. The `NEXT_PUBLIC_*` values are compiled into the image, so they have to be
   in the shell for every deploy. Four more switch something on, and the app never
   says that they are missing (the deploy does):
   `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` with `NEXT_PUBLIC_POSTHOG_HOST` for analytics,
   which the hosted app uses, and `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` with
   `NEXT_PUBLIC_STRIPE_EMBEDDED_CHECKOUT=true` for a card form on the app's own page
   in place of Stripe's.
2. `settings.json` holds the settings of the table in
   [deploy.md](deploy.md#environment-variables), as `{ "NAME": "value" }`. Every
   variable and secret of the Worker is handed to the app. Git and the image build
   ignore a file of that name in the root of the checkout; delete it afterwards.
   Later changes: `npx wrangler secret put NAME --name altorank-app`.
   A deploy stops when one that `secrets.required` lists in
   `cloudflare/wrangler.jsonc` is missing: without the Stripe key the app starts
   all the same, and asks nobody to pay.
3. It attaches the domain in `cloudflare/wrangler.jsonc` and turns the jobs on.
   **Cloudflare refuses the domain while a CNAME for that name exists**
   (`code: 100117`). The new version and the jobs are live by then, only the
   domain is missing. Write the old record down, it is the way back, then delete
   it and deploy again right after. Until the domain is attached the name leads
   nowhere, and resolvers remember that for up to half an hour, so see the same build
   answer first: `node cloudflare/deploy.mjs --try --secrets-file settings.json`, then
   open `/signin` on the address it prints. An A or AAAA record does not stop the
   deploy: Wrangler replaces it, and asks first only in a terminal. Write that one
   down before.
4. Set `CRON_SECRET` (a repository secret) and `APP_URL` (a repository variable) for
   the two GitHub workflows that add the hourly publish runs and three more generate
   runs ([deploy.md](deploy.md#the-github-actions-cron-fallback)). In a fork, first
   enable the two in the *Actions* tab, and the one that checks the app
   ([below](#when-the-app-does-not-answer)); in a public repository GitHub switches them
   off again after 60 days without activity. Without the two the app publishes once a
   day at 09:00 UTC, and articles that are queued without a date never go out on a site
   whose publish time is later than that.
5. If the app ran on Vercel, switch its Cron Jobs off there and disconnect the
   repository. Vercel calls its own deployment, whatever the domain points to, and
   every job would run twice on the same database.

To see a version before anybody else does, add `--try`: it deploys a second app,
`altorank-app-try`, on a workers.dev address, without the domain and the jobs, and
without the settings unless you hand them over. With them it works on the same
database. Its container costs money too. Delete the app afterwards with
`npx wrangler delete --name altorank-app-try` and answer yes when it asks about the
container. A script is not asked: there, find it with `npx wrangler containers list`
and end it with `npx wrangler containers delete <id>`.

For an install of your own, change `cloudflare/wrangler.jsonc`:

- your domain in `routes`;
- `secrets.required`: take out what you do not use, `SHOPIFY_API_KEY` and
  `SHOPIFY_API_SECRET` in any case. They belong to AltoRank's own app in the Shopify
  App Store. Don't make values up: any Stripe key turns billing on;
- for a database outside Europe, `JURISDICTION`, and the `locationHint` in
  `cloudflare/worker.mjs`.

### The log

`npx wrangler tail altorank-app` shows it live, and *Workers & Pages → altorank-app →
Observability* keeps it for seven days: every request, one line per job with its answer
(`cron /api/cron/publish -> 200 …`, an error when the job failed), and `app: …` for what
the app prints. Cloudflare stored nothing that this container printed (seen on 2026-12-30),
probably because it runs in the EU jurisdiction; no documentation says so. So the app
writes to files in the container, and the Worker copies what is new every minute, without
mail addresses. Lines from the last minute before a container ends can be missing.

### When the app does not answer

Every five minutes the Worker asks for `/api/health`, which answers 200 while the app
answers and can read its database. If it does not, the Worker asks again ten minutes
later, because an app that hangs is started again and back before that. If it still does
not answer, a mail goes to everybody in `ADMIN_EMAILS`: one an hour until the app
answers, and one more then.

The Worker sends these mails itself, through Resend. It needs `RESEND_API_KEY`, and
`RESEND_FROM_EMAIL` for any account but AltoRank's own. The first mail says that the alarm
is on. It comes within half an hour of the first deploy, and again when the key, the sender
or an address changes. If it does not come, look in the spam folder, then in the log for a
line that begins with `alarm:`. Without such a line, see whether `ADMIN_EMAILS` holds the
right address and `RESEND_API_KEY` is set.

It has its limits:

- It can miss an app that answers only some of the time.
- It does not notice a new version that never answers while the one before still serves
  ([below](#what-a-deploy-does)).
- It keeps what it has sent in a Durable Object. After a fault of those no mail may say that
  the app answers again.
- It runs at Cloudflare too, so it does not notice when Cloudflare, the domain, its
  certificate or the account is the trouble. `.github/workflows/app-check.yml` asks the
  same address from outside, a few times a day, and fails when it gets no good answer for
  ten minutes. GitHub then sends a mail to the person who last changed the schedule in that
  file or enabled the workflow, if they get mails for failed workflows (GitHub, *Settings →
  Notifications → Actions*). When only that mail comes, look at the domain, the Cloudflare
  account and `RESEND_API_KEY` first. In a fork it needs `APP_URL`, and to be enabled in
  the *Actions* tab.

### What a deploy does

Every version of the Worker has its own Durable Object, and each of those owns
at most one container. A deploy or a changed secret is a new version. Its
container starts beside the old one, and visitors stay with the old one until
the new one answers. Within a minute after that the old one is told to stop:
Next.js takes no new connections, finishes open requests and `after()` jobs, and
exits. After 15 minutes it is ended. After a changed secret Cloudflare cuts open
requests sooner, after five minutes; jobs and drafts still finish.

The script waits until visitors get the new version, and fails when they do not within
five minutes. They still get the old one then, but only until its container ends, and
nothing after that: deploy the last good commit again. Nobody waits like this after a
changed secret, and a second deploy of the same commit cannot be told from the first.
Look for `container: version … answers` in the log then.

To go back, deploy the last good commit again. Don't use `wrangler rollback` or the
Rollback button in the dashboard: it also brings back the settings of that time,
without a key that was added since.

Tried on 2026-12-30 with `wrangler dev` and the production build of the app:

| | Visits | Failed | Longest wait |
|---|---|---|---|
| two changes of version under traffic | 596 | 0 | 4.5 s |
| the container killed under traffic, twice | 185 | 0 | 17.9 s |

On Cloudflare itself, the same day, 617 visits during two more changes of version:
none failed, and the longest took 0.6 s.

### Size and cost

`CONTAINER_SIZE` in `cloudflare/wrangler.jsonc`: 1 vCPU, 1 GiB of memory, 4 GB of
disk. Memory and disk are paid for as long as the container runs, the processor
only while it works. At the list prices of 2026-12-30, running all month: $5 for
Workers Paid, about $6.35 for memory and $0.70 for disk, plus processor time. The
named size `basic` costs the same and has a quarter of the processor; with that,
a crawl of 120 pages kept everybody else waiting for up to six seconds at a time.

`JURISDICTION: "eu"` keeps the container in the EU, near a database that is there.

### One process serves everybody

On Vercel a request could count on an instance of its own. Here it cannot:

- What a request leaves running stays. A Supabase client made with the default
  options starts a timer that nobody stops; `createServiceClient()` turns it off
  (`lib/supabase/__tests__/service-client.test.ts`).
- `maxDuration` does nothing. Long jobs need a deadline of their own.
- The app calls itself for drafts and first looks. `SELF_INVOKE_URL` keeps those
  calls inside the container (`lib/content/fan-out.ts`).
- Limits counted in memory (`lib/tools/rate-limit.ts`) are exact, as there is one
  counter.

### Why not inside a Worker

1. A Worker may go on for 30 seconds after its answer. A first look runs in
   `after()` and takes minutes, so it would be cut every time.
2. `lib/public-tools/safe-fetch.ts` and `lib/cms/site-fetch.ts` refuse private
   addresses at the moment of connecting, in the `lookup` option of `node:https`.
   Workers ignore that option, so the check would silently be gone.
3. A Worker has 128 MB of memory.

Everything from here on is about that experiment, and about the data layer. It
was checked against the code at the commit that added this file, and against
vendor documentation fetched on 2026-09-05. Where a claim was not exercised, it
says so. Re-read against the code on 2026-10-16: the Next.js version, the route
names, the storage buckets and the data-layer counts are current as of that date;
the build and run results are still the 2026-09-05 experiment's and were not
repeated.

## Inside a Worker: what was actually tried

Versions: Next.js 16.2.4 (what `apps/web/package.json` pinned then; `^16.4.1` today),
`@opennextjs/cloudflare` 1.20.6 (published 2026-09-02, latest), wrangler
4.129.0, Node 22. Placeholder environment only: an unreachable Supabase URL,
a made-up anon key, a made-up `CRON_SECRET`. No database, no real key of any
kind.

### Install

```
npm install --no-save -w apps/web @opennextjs/cloudflare wrangler
```

refuses:

```
npm error Could not resolve dependency:
npm error peer next@">=15.5.24 <16 || >=16.3.3" from @opennextjs/cloudflare@1.20.6
```

The adapter's peer range excludes 16.2.4. The floor has moved with each Next.js
security release (1.19.0 accepted `>=16.2.3`, 1.20.0 `>=16.2.6`, 1.20.2
`>=16.2.11`, 1.20.3 onward `>=16.3.3`); `npm audit` in this repository lists
22 published advisories against 16.2.4 with `next@16.3.4` as the fix, so the
floor is not arbitrary. The adapter's website says "all minor and patch
versions of Next.js 16" are supported; the package's `peerDependencies` is
what npm enforces, and it says otherwise. The experiment continued with
`--legacy-peer-deps`, which is fine for an experiment and not for production.
The real fix was to move `apps/web` to Next.js 16.3.x or later, and that
has since happened (`next@^16.4.1`), so the install should no longer need
`--legacy-peer-deps`. Not re-run since.

### Build

With the two config files that are now in the repository
(`apps/web/open-next.config.ts`, `apps/web/wrangler.jsonc`):

```
cd apps/web && npx opennextjs-cloudflare build
```

Exit code 0. The complete list of everything it printed that was not routine:

```
WARN workerd compatibility_date: 2025-09-01, consider updating your wrangler config to a more recent date to benefit from the latest features and fixes.
⚠ The "middleware" file convention is deprecated. Please use "proxy" instead. Learn more: https://nextjs.org/docs/messages/middleware-to-proxy
ERROR Failed to copy /…/node_modules/color-string
```

The `ERROR` line did not stop the build. `color-string` is reached only from
`@react-pdf/renderer` (the monthly PDF reports); whether the report path works
at runtime is untested, see below. The `middleware` warning is Next.js 16
deprecating `middleware.ts` in favour of `proxy.ts` and has nothing to do with
Cloudflare; the adapter supports both (Node.js `proxy.ts` since 1.20.3, marked
experimental).

`next build` inside that run reported 46 routes, every one of them `ƒ`
(dynamic, rendered per request) and none `○` (static). That matters below:
there is nothing to cache, so none of the adapter's R2/KV/Durable Object cache
bindings are needed.

```
npx wrangler deploy --dry-run --outdir /tmp/x
Total Upload: 17216.12 KiB / gzip: 3626.62 KiB
```

17 MiB uncompressed. Cloudflare's limits page today states the Worker size
limit as 64 MiB uncompressed on both Free and Paid, with "no compressed size
limit". The adapter's documentation still quotes the older 3 MiB (Free) / 10
MiB (Paid) compressed figures; the bundle passes either way. One esbuild
warning about a duplicate object key `axisIndex` in the server bundle comes
from `fontkit` (again `@react-pdf`) and is benign.

On disk `.open-next/` is 50 MB: 46 MB of server function, 2.3 MB of static
assets (69 files). It is gitignored.

### Run

`npx wrangler dev --port 8797 --test-scheduled` with the placeholder values in
`.dev.vars`, then `curl`:

| Request | Vercel today | Workers (`wrangler dev`) | Meaning |
|---|---|---|---|
| `GET /signin` | 200 | **200**, `<title>Sign In \| AltoRank</title>`, 15 KB | Pages render. The middleware ran (`getUser()` against the unreachable Supabase returned no user; `/signin` is public). |
| `GET /dashboard` (no cookie) | 307 → `/signin` | **307 → `/signin`** | Deny-by-default middleware works. |
| `GET /?code=abc123` | 307 → `/callback?code=abc123` | **307 → `/callback?code=abc123`** | The stray-auth-code handler in middleware works. |
| `GET /clients` | 308 → `/workspaces` | **308 → `/workspaces`** | `next.config.ts` redirects are applied… |
| `GET /pricing`, `/blog/hello`, `/integrations` | 308 → `altorank.co/…` | **308 → `altorank.co/…`** | …including the external ones… |
| `GET /` (no `code`) | 308 → `https://altorank.co` | **404** | …except this one. See "Known gap" below. (Today only the hosted build sends `/` to altorank.co; every other build, a Workers deploy included, sends it to `/dashboard`.) |
| `GET /api/cron/publish` | 401 | **401** `{"error":"Unauthorized"}` | Cron auth runs before any database call. |
| `GET /api/cron/publish` with the `.dev.vars` secret | (runs) | **500** `{"error":"Expected 3 parts in JWT; got 1"}` | The secret matched, so `process.env.CRON_SECRET` is visible at runtime; the route then died on the placeholder anon key, which is the correct failure with no database. |
| `GET /favicon.ico` | 200 | **200** | Static assets served from the `ASSETS` binding. |

Then the cron path. `wrangler.jsonc` points `main` at
`apps/web/cloudflare/worker.mjs`, which wraps the generated handler and adds a
`scheduled` handler; `--test-scheduled` exposes a local endpoint that fires it:

```
curl "http://localhost:8798/cdn-cgi/local/scheduled?cron=0+9+*+*+*"
ok
```

and in the Worker log:

```
cron /api/cron/publish -> 500 {"error":"Expected 3 parts in JWT; got 1"}
```

The trigger fired, the handler mapped `0 9 * * *` to `/api/cron/publish`,
called it through the `WORKER_SELF_REFERENCE` service binding with
`x-cron-secret`, got past the auth check and failed on the database, exactly
like the direct request above. An expression with no mapping logs
`cron: no route for schedule "1 1 * * *"` and does nothing.

What this does **not** prove: anything that needs Supabase to answer. Signing
in, every dashboard page past the redirect, generation, publishing, the PDF
report, CMS credential encryption. Those need a real Supabase URL and keys in
`.dev.vars`, which the experiment deliberately did not have.

## `apps/web` on Workers, point by point

### `node:crypto` AES-256-GCM (`lib/crypto.ts`)

`createCipheriv`/`createDecipheriv` with `aes-256-gcm`, `getAuthTag`,
`setAuthTag`, `randomBytes`, `createHash("sha256")`. Cloudflare's Node.js
compatibility page for `node:crypto` says all APIs are supported except
`generateKeyPair` with DSA/DH, `argon2`, the `ed448`/`x448` curves and FIPS
toggling. None of those is used. Requires the `nodejs_compat` flag, which
`wrangler.jsonc` sets. Not exercised in the run above (it needs a CMS
connection); confidence high from the documentation.

### Streaming responses (SSE)

Two routes build a `ReadableStream` and send `text/event-stream`:
`app/api/generate/route.ts` (the editor's live draft) and
`app/api/editor/rewrite/route.ts` (the editor's whole-article rewrite). The
post-signup pipeline no longer streams; it runs as a background job
(`app/api/onboard/run/route.ts`) that the setup screen polls. Workers stream
responses natively and Cloudflare's limits page says there is "no hard limit
on duration for HTTP-triggered Workers. As long as the client remains
connected, the Worker can continue processing." The limit that applies is CPU
time, not wall time: 30 seconds by default on Paid, raisable to 300,000 ms
with `"limits": { "cpu_ms": 300000 }`, which `wrangler.jsonc` does. Generation
is almost entirely waiting on the model API, so CPU time is a small fraction
of the 103-second wall time per draft measured in
`lib/content/generate-queue.ts`. Not measured on workerd.

### `after()`

The first look, audits, and emails after an answer run in it. The adapter lists
`after()` as supported; it maps onto `ctx.waitUntil`, which ends 30 seconds after the
answer. Untested here.

### Request duration versus the generation path

| Path | Declared | Vercel Hobby | Vercel Pro | Workers Paid |
|---|---|---|---|---|
| `/api/cron/generate`, `/api/cron/analyze`, `/api/cron/geo`, `/api/cron/site-pages`, `/api/onboard/start`, `/api/onboard/run` | `maxDuration = 300` | 300 s max | 300 s default, 800 s max | wall: unlimited while the caller is connected; CPU: up to 300 s |
| `/api/audit`, `/api/growth-plan`, `/api/cron/publish` | `maxDuration = 60` | fine | fine | fine |
| A cron invocation (`scheduled` handler) | – | – | – | 15 minutes wall, per Cloudflare's limits page |

`cron/generate` caps itself at `MAX_ARTICLES_PER_RUN = 2` (about 206 s) to fit
Vercel's 300. On Workers the `scheduled` handler has 15 minutes and calls the
route through the service binding, where the route runs under the HTTP
limits. The 300-second self-imposed budget still holds and could be raised;
this document does not recommend changing it until a real run has been
measured on workerd.

One limit with no Vercel equivalent: a Worker invocation may have at most six
outgoing connections waiting for response headers at once (further requests
queue, they do not fail). The site crawler and the audit fan out many
fetches; expect them to be slower, not broken. Not measured.

### `sharp` and image processing

The app does not use `sharp` itself; Next.js brings it along for its image optimizer.
Image work is: `lib/storage/images.ts`
downloads bytes with `fetch` and uploads them to Supabase Storage (works
anywhere `fetch` works); `@react-pdf/renderer` renders the monthly report to a
`Buffer` (`lib/reports/generate.ts`). `@react-pdf` bundled, with the two
warnings quoted above, and was not run. It depends on `yoga-layout` (WASM) and
`fontkit`; WASM runs on workerd, but the adapter's changelog shows it had to
patch how Next.js 16.3 loads WASM chunks, so treat the report path as
**unverified** until `/api/cron/reports` has been run once against a real
database.

`next/image` is used three times, all for local SVGs under `public/brand/`,
which Next serves as-is without the optimizer. If remote images ever go
through `next/image`, the `/_next/image` route on Workers needs Cloudflare's
Images binding or `images.unoptimized: true`.

### `lib/audit/lenient-fetch.ts`

The one place that uses `node:https`/`node:http` directly, to retry a fetch
with `rejectUnauthorized: false` when a site serves a broken certificate
chain. Under `nodejs_compat` with a compatibility date of 2025-08-15 or later
the Node HTTP client modules exist, but they are implemented on top of the
Workers `fetch`, which has no switch to skip certificate verification. So the
lenient retry will run and fail the same way the strict attempt did; a site
with a broken chain reads as unreachable in an audit instead of as "reachable,
chain unverified". Cosmetic loss, not a crash. Not tested (needs such a site).

### Bundle size

Above: 17.2 MiB / 3.6 MiB gzip against a 64 MiB uncompressed limit.
`googleapis` (Search Console, GA4, PageSpeed, indexing) is the largest single
dependency and is included in that figure.

### ISR, cache bindings

Not needed. Every route is dynamic; the middleware reads the session cookie on
every request. `open-next.config.ts` is `defineCloudflareConfig()` with no
arguments, which the adapter documents as "SSR route will work out of the box
without any caching config". If a static or ISR page is ever added, the
adapter needs an R2 bucket (incremental cache) and a Durable Object queue.

### Crons: the Hobby problem goes away

`apps/web/vercel.json` registers fourteen schedules. On Vercel Hobby a schedule
that fires more than once a day fails the whole deployment (see
[deploy.md](deploy.md#crons-and-the-hobby-limitation)). Cloudflare Cron
Triggers have no such rule, so three jobs run on the `docker/crontab`
schedules instead of the daily ones: `publish` every 15 minutes (a site's
local publish time is reached in every timezone; at 09:00 UTC only, any site
whose publish time falls later in the day would never auto-publish), `analyze`
every 10 minutes, and `generate` four times a day (each run writes at most two
drafts).

The mapping, as committed in `apps/web/wrangler.jsonc` and
`apps/web/cloudflare/worker.mjs` (the hosted app's own is in `/cloudflare`):

```jsonc
"triggers": {
  "crons": [
    "*/15 * * * *",       // /api/cron/publish
    "*/10 * * * *",       // /api/cron/analyze
    "0 3 * * *",          // /api/cron/serp
    "20 3 * * *",         // /api/cron/serp-collect
    "0 4 * * *",          // /api/cron/analytics
    "0 5 * * *",          // /api/cron/exchange
    "0 6 1 * *",          // /api/cron/reports
    "0 1,7,13,19 * * *",  // /api/cron/generate
    "30 7 * * *",         // /api/cron/refresh
    "0 8 * * *",          // /api/cron/geo
    "0 10 * * *",         // /api/cron/site-pages
    "0 11 * * *",         // /api/cron/ops-digest
    "30 8 * * *",         // /api/cron/shopify-billing
    "30 9 * * *"          // /api/cron/trial-guarantee
  ]
}
```

Cloudflare delivers only the expression to the handler (`controller.cron`),
not a path, so `worker.mjs` holds the same expressions as keys and calls the
matching route with the `CRON_SECRET` Worker secret. No two jobs may share an
expression. `apps/web/lib/__tests__/cron-schedules.test.ts` fails when the two
files disagree with each other, with `vercel.json`, with `docker/crontab` or
with the routes under `app/api/cron/`.

Limits: 5 Cron Triggers per account on Workers Free, 250 on Paid. Fourteen
triggers therefore need the Paid plan, which the 10 ms CPU limit on Free
requires anyway. The two GitHub workflows (`generate-cron.yml`,
`publish-cron.yml`) are not needed beside these triggers, which already run both
jobs as often. They are needed beside `cloudflare/wrangler.jsonc`, which keeps the
daily times of `vercel.json`. If you arm them, set the `APP_URL` repository
variable; outside `AltoRank/altorank` they refuse to run without it.

### Environment variables

Verified: values in `.dev.vars` reach `process.env` at runtime (the
`CRON_SECRET` comparison passed). In production, every server-side variable
from the table in [deploy.md](deploy.md#environment-variables) becomes a
Worker secret:

```
cd apps/web
for v in SUPABASE_SERVICE_ROLE_KEY ANTHROPIC_API_KEY ENCRYPTION_KEY CRON_SECRET RESEND_API_KEY …; do
  npx wrangler secret put "$v"
done
```

`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and
`NEXT_PUBLIC_APP_URL` are inlined by `next build`, so they must be in the
shell (or a `.env.production` file) when `opennextjs-cloudflare build` runs.
Both are public by design; putting them in `wrangler.jsonc` `vars` as well
does no harm.

### Middleware

`middleware.ts` is the Edge-runtime convention and runs on Workers as shown
above. When the app moves to `proxy.ts` (Node runtime, what Next.js 16 wants),
the adapter bundles it as a Node.js middleware; that support is marked
experimental in 1.20.3.

### Known gap: the root redirect

On 2026-09-05 `next.config.ts` redirected `/` to `https://altorank.co` unless
the request carried `?code=` (an auth code has to reach the middleware
instead), and on Workers `/` answered 404. The other seven redirects in the
same file worked, including the external ones and the `/clients/:path*`
pattern; the root one was the only redirect with a `missing` condition, so
that condition is the likely cause (moderate confidence; not traced into the
adapter). There is no `app/page.tsx` to fall back to.

Today the altorank.co redirect applies only to the hosted build. Every other
build, which a Workers deploy always is, sends `/` to `/dashboard` with the
same `missing: [{ type: 'query', key: 'code' }]` condition, so the gap is
expected to remain (not re-run). Cheapest fix if this path is pursued: handle
`/` in `middleware.ts`, which already inspects `/?code=`.

### Region

`vercel.json` pins functions to `fra1` beside the EU Supabase project. Workers
run wherever the request arrives; every request then makes at least one round
trip to Supabase for `getUser()`. `"placement": { "mode": "smart" }` in
`wrangler.jsonc` lets Cloudflare move execution nearer the backend; it is not
set in the committed config because it should be measured, not assumed.

## Database, auth, storage: what the code needs

Counted in `apps/web` on 2026-09-05; the migration, policy, trigger and `.rpc()` figures re-counted on 2026-10-16.

**Postgres via PostgREST.** Every query module uses `@supabase/supabase-js`
over HTTP. There is no `pg`, no Drizzle, no Prisma and no realtime channel.
Five `.rpc()` calls in three modules (`lib/public-tools/spend.ts`,
`lib/billing/run-budget.ts`, `lib/billing/checkout-attempt.ts`) reserve spend
atomically in SQL functions. 110 migrations in
`apps/web/supabase/migrations/`, which between them:

- `create policy` 95 times and `enable row level security` on 53 tables. The
  policies call `auth.uid()` and SQL functions such as
  `public.user_account_ids()`, `public.user_admin_account_ids()` and
  `public.user_workspace_ids()`, all `security definer` and all reading
  `auth.uid()`. RLS is the second line of
  defence behind the application's own scoping; take it away and every query
  module has to enforce the account boundary itself.
- Reference `auth.users` (foreign keys) or `auth.uid()` in 21 files.
- Insert into `storage.buckets` and create a policy on `storage.objects`
  (migration 045, the `article-images` bucket).
- Mention `gen_random_uuid()` 40 times and `jsonb` 84 times.
- Define PL/pgSQL functions in 16 files and `create trigger` 19 times in 10
  files. The triggers are security-bearing: they keep approvals, member roles
  and site access, billing columns and other server-written fields out of a
  signed-in user's reach. No extensions.

**Auth via GoTrue.** 13 distinct `supabase.auth.*` calls: `getUser` (22
sites), `getClaims`, `getSession`, `signInWithPassword`, `signOut`,
`setSession`, `exchangeCodeForSession`, `verifyOtp`, `updateUser`, and the
service-role admin API `admin.generateLink` (the app's own confirm / reset /
magic-link emails via Resend), `admin.getUserById`, `admin.listUsers`,
`admin.signOut`. Session cookies are managed by `@supabase/ssr` in
`middleware.ts`.

**Storage.** Two buckets: `article-images` (created by migration 045) and
`reports` (created private by migration 066). Upload, `getPublicUrl`.

### Option A: hosted Supabase (what production uses)

Nothing changes except where the Worker's secrets point. Free tier: 500 MB
database, 1 GB storage, 5 GB egress, and "free projects are paused after 1
week of inactivity" (a paused project makes every page a 500 until someone
unpauses it). Pro: $25 a month, including a $10 compute credit that covers one
Micro instance, 8 GB disk, 100 GB storage, 250 GB egress.

### Option B: self-hosted Supabase on a VM

Supabase's own `docker compose` stack: Postgres, Auth (GoTrue), PostgREST,
Storage, Realtime, Studio, Envoy, postgres-meta, imgproxy, Supavisor, Edge
Runtime, optionally Logflare and Vector. Supabase's stated minimum is 4 GB RAM,
2 cores, 40 GB SSD. The app needs Postgres, Auth, PostgREST and Storage;
the rest can be disabled. You operate backups, upgrades and TLS, and you
configure the auth URL allow-list and storage buckets from files instead of a
dashboard. Hetzner-class pricing for that VM is a few euros a month (order of
magnitude; not checked against a current price list).

Not Cloudflare, but it is the one way to run the whole product without a
managed database vendor.

### Option C: replace Supabase with Cloudflare primitives

What it would take, honestly:

| Supabase piece | Nearest Cloudflare thing | Gap |
|---|---|---|
| Postgres | **D1** (SQLite; 10 GB max on Paid, 500 MB on Free) | Not Postgres. No `auth.uid()`, no RLS, no `storage`/`auth` schemas, no `jsonb`, no `gen_random_uuid()`, no `security definer`. All 110 migrations rewritten by hand, the triggers included; the 95 policies become application code in every query module. |
| Postgres | **Hyperdrive** | "Turn your existing regional database into a globally distributed database." It pools and caches connections to a Postgres you still host. And the app speaks PostgREST over HTTP, not the Postgres wire protocol, so Hyperdrive would only matter after a rewrite to a SQL client. |
| GoTrue | nothing | Cloudflare Access is for a workforce, not for a product's customers. An auth library (Better Auth, Lucia, Auth.js) plus your own user, session and token tables, plus re-implementing the admin-generated link flow the auth emails rely on. |
| Storage | **R2** | The easy part: two modules, `upload` and a public URL. R2 has no row-level policies; public reads are per bucket. |
| PostgREST + supabase-js | nothing | Every one of the 13 query modules rewritten against whatever replaces the database. |

Estimate: weeks of work for one engineer who knows the schema, before any
data migration, and the result is a different product from the one this
repository ships (the migrations and RLS are the shared contract between
hosted, Docker and any future deployment). Not recommended.

## Recommendation

1. **Marketing on Pages** stays; it deploys from its own repository (see the
   last section).
2. **`apps/web` in one container behind a Worker** (first section). Inside a
   Worker it loses its long jobs and its protection against private addresses,
   so the config for that stays an experiment.
3. **Supabase stays external**, hosted or self-hosted. Do not move the data
   layer to D1.

### Cost, per month, order of magnitude

| | Vercel Hobby | Vercel Pro | Cloudflare Workers Paid |
|---|---|---|---|
| Base | $0, personal and non-commercial use only under Vercel's Hobby terms | $20 per seat, includes $20 of usage credit | $5 per account |
| Included | 100 GB transfer, 1M function invocations | 1 TB transfer, usage-billed functions (active CPU + provisioned memory) | 10M requests and 30M CPU-ms, then $0.30 per million requests and $0.02 per million CPU-ms; no egress charge |
| Function duration | 300 s hard | 300 s default, 800 s max | no wall limit; CPU up to 300 s per request, 15 min per cron |
| Crons | daily only, one run per day per cron, hour precision | any schedule | any schedule, 250 triggers |
| Static site | – | – | Pages Free: 500 builds a month, 1 concurrent build, 20,000 files, 25 MiB per file |
| Database | Supabase Free $0 (pauses after a week idle) or Pro $25 | same | same |

Realistic totals: Hobby + Supabase Free is $0 with a once-a-day product;
Workers Paid + Pages Free + Supabase Pro is about $30, and with the container about
$37 plus processor time; Vercel Pro + Supabase Pro is about $45 plus function usage. A self-hosted Supabase VM replaces the
$25 with the VM's price and your time.

## Checklist for the experiment inside a Worker

```
[x] apps/web on Next.js >= 16.3.3 (npm install refuses the adapter below that; done, ^16.4.1)
[ ] npm install --no-save -w apps/web @opennextjs/cloudflare wrangler
[ ] npx wrangler login   (or CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID in the shell)
[ ] NEXT_PUBLIC_SUPABASE_URL / _ANON_KEY / NEXT_PUBLIC_APP_URL in the shell for the build
[ ] npm run cf:build -w apps/web
[ ] apps/web/.dev.vars with real (staging) Supabase values; npx wrangler dev --test-scheduled
[ ] sign in, open the dashboard, generate a draft, publish, run
    curl "http://localhost:8787/cdn-cgi/local/scheduled?cron=0+6+1+*+*"   (reports; the PDF path)
[ ] decide the `/` redirect (middleware or a page)
[ ] wrangler secret put for every server-side variable in deploy.md
[ ] npm run cf:deploy -w apps/web
[ ] custom domain on the Worker; NEXT_PUBLIC_APP_URL, Supabase Auth Site URL,
    Google redirect URI and the Stripe webhook all point at it
[ ] curl -H "x-cron-secret: …" https://<worker>/api/cron/analyze → 200
[ ] remove the Vercel project or leave it as a fallback, not both live on one domain
```

### What is in the repository for the experiment

- `apps/web/open-next.config.ts`: `defineCloudflareConfig()`, nothing else.
- `apps/web/wrangler.jsonc`: `nodejs_compat`, compatibility date
  2025-09-01, the assets and self-reference bindings, `cpu_ms: 300000`, the
  fourteen Cron Triggers.
- `apps/web/cloudflare/worker.mjs`: `fetch` from the generated worker plus the
  `scheduled` dispatcher. Plain JavaScript, so `next build`'s type-check never
  sees it.
- `apps/web/package.json`: `cf:build`, `cf:preview`, `cf:deploy`. They assume
  the adapter and wrangler are installed; they are deliberately not
  dependencies, so `npm ci` on Vercel and in CI is unchanged.
- `apps/web/tsconfig.json` excludes `open-next.config.ts` and `cloudflare/`
  (otherwise `next build` fails to type-check when the adapter is not
  installed, i.e. on Vercel). `eslint.config.mjs` ignores `.open-next/` and
  `.wrangler/` (linting 46 MB of generated bundles runs Node out of heap).
- `apps/web/.gitignore`: `.open-next/`, `.wrangler/`, `.dev.vars`,
  `cloudflare-env.d.ts`.

`next build`, `vitest` (82 files, 827 tests) and `eslint` were run after these
were added; the first two pass, and eslint reports the same eight pre-existing
errors it reported before, none in the new files.

## The marketing site on Pages

Moved to `AltoRank/altorank-marketing` on 2026-09-06, along with its deploy
workflow. Nothing in this repository builds or deploys it any more.
