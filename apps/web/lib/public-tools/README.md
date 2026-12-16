# Public tools

`POST /api/public/tools/<slug>` — fetch-only tools are anonymous. AI, search and growth plans require a verified account.
CORS allows `https://altorank.co` and `https://www.altorank.co` (`lib/growth-plan/http.ts`).

## Contract

Request: a JSON body, validated by the tool's zod schema.

```
200  { ok: true, data: { blocks: Block[] }, cached?: boolean }
err  { ok: false, error: "<sentence for a visitor>", code }
```

| code | status | when |
|---|---|---|
| `invalid_input` | 400 | body is not JSON, fails the schema, or names a private/local address |
| `not_found` | 404 | no tool with that slug |
| `rate_limited` | 429 | per-IP window for this tool is used up (`Retry-After` is set; CORS exposes it and the `X-RateLimit-*` headers, so a widget on altorank.co can read the real wait) |
| `daily_cap` | 429 | paid tools only: today's shared budget is spent |
| `auth_required` | 401 | sign in or create an account |
| `email_unverified`, `forbidden` | 403 | verification required or disallowed request origin |
| `account_cap`, `network_cap`, `plan_cap` | 429 | shared UTC day limit |
| `unavailable` | 503 | reservation unavailable, no provider work |
| `upstream` | 502 | the site or a provider failed or timed out |
| `unknown` | 500 | our bug (logged; the caller sees a generic sentence) |

Blocks (`blocks.ts`): `text`, `list`, `table`, `kv` (items carry an optional
`status: pass | warn | fail | info`), `code`. Use the builders in `blocks.ts`.

## Adding a tool

1. Write `tools/<slug>.ts` exporting a `defineTool({...})` (`types.ts`):
   - `slug`, `kind` (`fetch` | `ai` | `data`), `input` (zod; use `publicUrl` from `url.ts` for any URL field),
   - `perIpLimit: { limit, windowMs }`,
   - `estimateCents` — 0 for `fetch`; for paid kinds, a deliberate upper estimate of one run,
   - optional `cacheTtlMs` (default 5 min, 0 disables),
   - `run(input, ctx) => Promise<Block[]>`.
2. Add it to `TOOLS` in `registry.ts`.
3. Add `__tests__/<slug>.test.ts`. Pass a fake `ctx.fetch`; never hit the network or Supabase.

Inside `run`:

- **Fetch URLs only through `ctx.fetch`** (the SSRF-guarded `safeFetch`). Never `fetch()`,
  `fetchSite()` or an SDK pointed at a user-supplied URL. Pass `signal: ctx.signal`.
- **AI**: `askHaiku` / `askHaikuJson` from `ai.ts` (pinned model, capped output, spend recorded,
  errors mapped to `upstream`). Pass `signal: ctx.signal`.
- **DataForSEO**: `dataforseoLive` from `data.ts` (live endpoints only).
- Throw `ToolError(code, sentence)` for anything the visitor should read. Anything else becomes `unknown`.

The handler (`handler.ts`) does the rest in this order: validate → cache → per-IP limit →
spend reservation (paid kinds only; fails closed) → run with a 45s deadline.

## Paid tools: shared pieces

- `fields.ts`: zod fields matching the altorank.co forms (`requiredText`, `optionalText` where "" means
  absent, `pastedText` with a word cap, `choice`, `countryInput`, `publicDomain`). Field names and limits
  must match the marketing repo's `src/data/server-tools.ts`; `__tests__/paid-registry.test.ts` holds a
  body per form.
- `locations.ts`: form country code (`us`, `gb`, …) to DataForSEO location + language.
- `prompt.ts`: visitor input goes in a named tag (`tagged`) under `INPUT_RULES`; helpers for checks done
  in code rather than trusted to the prompt (`charLength`, `unsupportedTerms`, `lostFigures`).
- `labs.ts`: the DataForSEO Labs keyword fields the data tools read. Missing numbers stay null.
- Tools that take pasted text set `cacheTtlMs: 0`.

## Spend guard

Apply migrations 091 and 127 before deployment. Send JSON with credentials
from the marketing origin. The route checks the session and membership
before returning a cached answer. Cache hits cost no runs. The shared RPC
checks the user, account, network and budget together. Every fresh attempt
counts, including provider errors and timeouts that might still incur costs.

Per UTC day, each user and each account can start up to 3 runs, including
one new growth plan. Each IPv4 or IPv6 /64 can start 10. Only keyed network
digests are stored. Older buckets are pruned on the next successful reservation.
Per-tool hourly limits remain in memory. Provider rows use `public-tool.<slug>`.

`PUBLIC_TOOLS_DAILY_CAP_CENTS` defaults to 100 with billing enabled and 0
otherwise. Set 0 to block new paid runs. This caps **estimated reservations**,
not the provider invoice. Growth plans reserve 30 cents. Onboarding has its
own budget and does not use this RPC.
