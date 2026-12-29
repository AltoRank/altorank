# Contributing to AltoRank

Issues and pull requests are welcome. The [README](README.md#contributing)
lists the two things that get a patch rejected however good the code is: a way
to publish that no person is accountable for, and a claim the repository
cannot support. This file covers the rest.

## Before you send a patch

1. **Never render an unknown as zero.** A number nobody measured, displayed as a
   measurement, is a fabricated claim even when no human typed it. Use
   `number | null`, render an em dash, and average only over rows that have a
   value.
2. **One implementation per behaviour.** Generation lives in
   `lib/content/generate.ts`; the streaming route and the cron both call it.
   Resist the second copy.
3. **An account is not a workspace.** By default RLS stops only one account
   reading another's data; every read a page renders must also name its
   workspace. [AGENTS.md](AGENTS.md) explains why, and the tests in
   `apps/web/lib/queries/__tests__/workspace-scope*.test.ts` fail CI when a
   query forgets.

`npm run test` runs the unit tier (mocks only, no services needed; two test
files need `python3`). The db tier, `npm run test:db`, runs against a local
Supabase only.

## The marketing site

The marketing site (altorank.co) lives in its own private repository,
`AltoRank/altorank-marketing`. It moved out of this tree on 2026-09-06 so the
product stays open while positioning and pricing copy do not. Nothing here
imports it. The two are coupled in two places, each of which must be changed
in both repositories together:

- the plan limits noted in `apps/web/lib/stripe.ts` and
  `apps/web/lib/billing/quota.ts`;
- the public tools' form contract: the field names and limits in
  `apps/web/lib/public-tools/fields.ts` and each tool's schema must match the
  marketing site's `src/data/server-tools.ts`
  (`apps/web/lib/public-tools/__tests__/paid-registry.test.ts` holds one body
  per form).
