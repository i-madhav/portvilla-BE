# Session spend: reserve open sessions, cap the platform per day, shorten tokens

## Status
Accepted (owner, 2026-12-07). **This file is the decision and the live tracker**; §Execution is updated in the
same commit as the work. It amends
[`2026-09-13-session-cost-guards.md`](2026-09-13-session-cost-guards.md) and serves finding
#4 of the 2026-12-07 voice architecture audit.

## Context

The monthly minute budget (120 min per profile) counts only **ENDED** sessions. The
2026-09-13 decision accepted "a lag of ≤ 10 min that the hard cap already bounds", but
that holds only for one session at a time. Sessions running at once are all invisible to
the budget until they end:

- 12 visitors (or bots) who click Talk within a few minutes all pass the gate.
  The profile can spend its whole month in 10 minutes and overshoot by up to 12 × 10 min.
- The only other gate on `POST /session` is 5 per minute **per IP**. Rotating IPs gets
  around it.
- **Guest (intro) sessions have no budget at all.** Every landing-page view mints one.
- Participant tokens live **2 hours**. A token only has to be valid when the visitor
  connects: LiveKit refreshes connected participants' tokens itself, and "expiration only
  impacts the initial connection" (LiveKit docs, Access tokens & grants). A 2-hour token
  lets someone stockpile mints and connect them all at once later.

There is no platform-wide ceiling, so the total spend has no upper bound.

## Decision

### 1. Tokens live 10 minutes (was 2 h)

The portfolio page connects straight after minting. The landing page mints on mount and
connects when the orb shows. LiveKit's own guidance is a TTL of 10 minutes or less. This
bounds stockpiling, and it bounds how long an unused PENDING row can still turn into spend.

### 2. Open sessions reserve their worst case against the profile's month

An **open** session is a PENDING or ACTIVE row created within the **open window**: token
life (10 min) + the longest session (`SESSION_MAX_MINUTES`, the same env name and default
of 10 as the worker) + 5 min of webhook slack = 25 min. After that a PENDING row can no
longer connect, and an ACTIVE row has been ended by the worker's cap. So a lost
`room_finished` webhook cannot reserve minutes forever.

`createUserSession` decides, using pure functions in `domain/minute-budget.ts`:

| Ended minutes this month | + open × max minutes | Answer |
|---|---|---|
| ≥ budget | — | 429 `MINUTE_BUDGET_EXHAUSTED` (unchanged, monthly) |
| < budget | ≥ budget | 429 `AGENT_BUSY`, with `retryAfterSec` = the session cap: temporary |
| < budget | < budget | mint |

The new session itself is not reserved before the check. As before, the last session of a
month can overshoot by at most one cap.

### 3. A platform-wide daily ceiling: the kill switch

`PLATFORM_DAILY_MINUTES` (unset → 600, `0` → unlimited, anything else non-numeric fails
boot, the same rule as the monthly budget). It applies to **every** mint, guest and
portfolio, before the profile check.

Spend today = minutes of ENDED sessions created since 00:00 UTC + the time each ACTIVE
session in the open window has run so far (capped at the session max).

This counts **time actually spent, not worst-case reservations**. A landing-page view
mints a guest session, so reserving 10 minutes per PENDING row would trip the ceiling on
ordinary traffic. The overshoot is bounded by the open sessions at the moment of the check.

When it trips: 429 `DAILY_CAPACITY_REACHED` with `resetsAt` = next 00:00 UTC, logged at
**error** level so error tracking raises it.

### 4. The portfolio page says "busy", not "broken"

`usePortfolioVoice` maps `AGENT_BUSY` and `DAILY_CAPACITY_REACHED` to a new `busy` status.
`VoiceStage` shows the Talk button with "busy right now, try again in a few minutes"
instead of the generic error. `MINUTE_BUDGET_EXHAUSTED` stays `resting`. The landing page
keeps logging a failed mint, as it does today.

## Alternatives Considered

| Option | Pros | Cons |
|---|---|---|
| **Reserve open sessions per profile + platform daily ceiling on time spent + 10-min tokens (chosen)** | Overshoot is bounded to about one session per profile; guests are covered; no new collection; self-heals after lost webhooks | Two extra queries per mint; a profile near its budget can be "busy" for a few minutes |
| Fixed per-profile concurrency cap (e.g. 3) | One count, simple message | Only slows a bot, never stops one; reservation already bounds overshoot. **Cut (YAGNI)** |
| Reserve worst case for guest sessions too | One rule for both kinds | Guests mint on page view, so ordinary traffic would trip it. The daily ceiling covers guests instead |
| Atomic counters (`findOneAndUpdate`) | Closes the check-then-insert race | New collection and state to keep in sync for a race worth one extra session, which the per-IP throttle already bounds. **Cut** until a burst ever breaches the ceiling |
| Sweep job that ends stale ACTIVE rows | Exact ended-minute totals after a lost webhook | A scheduler for a rare case; the open window already stops stale rows reserving. **Cut** |
| Stop storing `participantToken` | Smaller blast radius if the DB leaks | Separate change (audit P2); a 10-minute token is already nearly worthless |
| Bot check (Cloudflare Turnstile) on `POST /session` | Stops scripted mints, which the other options only bound | Needs a Cloudflare site and keys only the owner can create. **Next phase** |

## Consequences

- Each portfolio mint adds two cheap queries (count open, platform spend), and each guest
  mint adds the platform one. All use a new `{status, createdAt}` index.
- A popular profile near its budget can answer `AGENT_BUSY` for a few minutes while
  conversations are open, then recover by itself.
- **Watch for:** a landing visitor whose orb shows more than 10 minutes after page load
  (background tab) now gets a refused connect and no intro. If that shows up, mint when the
  orb becomes visible instead of on mount.

## Execution

| # | Change | Repo | Status |
|---|---|---|---|
| 1 | 10-min token TTL; open window; reservation rule + `AGENT_BUSY`; repository `countByProfile` reused; spec | BE | Done (uncommitted) |
| 2 | `PLATFORM_DAILY_MINUTES`; platform spend queries + index; `DAILY_CAPACITY_REACHED` on every mint; spec; `.env.example`; Swagger | BE | Done (uncommitted) |
| 3 | `busy` status in `usePortfolioVoice`, copy in `VoiceStage` | FE | Done (uncommitted) |
| 4 | Live check against local Mongo: seed open/ended rows, mint, read the 429 bodies | — | Done (API side); `busy` copy not seen in a browser |
| 5 | Turnstile bot check on `POST /session` | BE + FE | Waits on owner (Cloudflare keys) |

**Done when** a profile with 12 open sessions answers `AGENT_BUSY`, one over its month
answers `MINUTE_BUDGET_EXHAUSTED`, any mint past the daily ceiling answers
`DAILY_CAPACITY_REACHED`, and the portfolio page shows "busy" for the first and third.

## Verification

**2026-12-07, by hand-built fakes (no Mongo):** `pnpm test` 309/309 (18 suites), including
the new rules in `minute-budget.spec.ts` (parsing, day/open windows, busy vs exhausted,
time spent so far) and the service cases in `session.service.spec.ts` (12 open →
`AGENT_BUSY`; ended ≥ budget → `MINUTE_BUDGET_EXHAUSTED`; guest and portfolio mints →
`DAILY_CAPACITY_REACHED` past the ceiling; `PLATFORM_DAILY_MINUTES=0` turns it off; guests
never touch the monthly budget). `pnpm build` and the FE `npm run build` pass. ESLint on
`src/session` reports 3 `no-unnecessary-type-assertion` errors, all on lines this change did
not touch.

**2026-12-07, live (phase 4):** the built API (`node dist/main.js`, port 3100) against a
throwaway `mongo:7` container on 127.0.0.1:27018, with no Sentry. Port 27017 was held by
another project's Mongo, so nothing was written there. One public profile was seeded, and
`sessions` was reset before each case:

| # | Seeded state | Mint | Answer |
|---|---|---|---|
| 1 | nothing | portfolio | 201; the token's `exp − nbf` is 10 min |
| 2 | 12 PENDING, minted 2 min ago | portfolio | 429 `AGENT_BUSY`, `retryAfterSec: 600` |
| 3 | 12 ENDED × 10 min this month | portfolio | 429 `MINUTE_BUDGET_EXHAUSTED`, `resetsAt` 2027-01-01 |
| 4 | 119 guest ENDED × 5 min today + 1 ACTIVE 6 min in (601 min) | guest | 429 `DAILY_CAPACITY_REACHED`, `resetsAt` next 00:00 UTC |
| 5 | same | portfolio | 429 `DAILY_CAPACITY_REACHED` |
| 6 | 12 PENDING + 12 ACTIVE minted 30 min ago (lost webhooks) | portfolio | 201: outside the open window, nothing reserved |
| 7 | 12 ACTIVE minted 20 min ago | portfolio | 429: inside the window, still reserved |

Mongoose built the new `{status: 1, createdAt: -1}` index. The scripts are throwaway, not
committed. A real profile document needs `userId`: the first run seeded one without it, and
`ProfileRepository.toRecord` threw (test data, not this change).

**Not run:** the `busy` copy in a browser. The public page needs a full profile to render.
The change is two typed branches and passes `npm run build`.
