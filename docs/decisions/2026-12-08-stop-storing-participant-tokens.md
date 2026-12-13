# Stop storing LiveKit participant tokens

## Status
Accepted (2026-12-08). Built and verified; uncommitted. The production `$unset` is owed by the owner.

## Context

Finding #11 of the 2026-12-07 voice architecture audit: every session row in Mongo holds the
full LiveKit participant JWT (`sessions.participantToken`).

- **Nothing reads it back.** The token is minted in `SessionService.createSession`, returned
  once in the `POST /sessions` response, and never used again. The webhook matches on
  `roomName` and `participantIdentity`; activity and budgets read status and timestamps.
  The stored copy exists only because `SessionMapper.toResponseDto` takes the token from the
  saved record.
- **The lifetime part is already done.** The audit said to cut the token from 2 hours to a few
  minutes. `SESSION_TOKEN_TTL_MINUTES = 10` shipped with
  `2026-12-07-session-spend-reservation-and-daily-ceiling.md`, which listed "stop storing it"
  as a separate change. This is that change.
- **A stored bearer credential is a liability with no upside.** A 10-minute token is nearly
  worthless once old, but a database dump, a backup, or a debugging query run within those
  10 minutes hands out working room joins on our LiveKit bill. The 2026-06-14 session-module
  doc kept it unencrypted because it "has no privilege beyond room join". That is still true,
  but joining a room starts a paid agent.
- **The shorter lifetime exposes a frontend bug.** The landing page mints a guest token when
  it loads and joins when the orb appears. A visitor who stays on the first screen for more
  than 10 minutes, then scrolls, joins with an expired token. The join fails, and every retry
  reuses the same dead token, so the orb never speaks. Separately, if the orb appears before
  the mint returns, the join waits for the orb to leave and come back, because the token is
  held in a ref that does not re-run the join.

## Decision

**Backend: the token leaves the data model.**

1. Drop `participantToken` from `ISession`, the `Session` schema, `ISessionRecord` and
   `CreateSessionData`. The repository no longer writes or reads it.
2. `SessionMapper.toResponseDto(record, livekitUrl, participantToken)`: the service passes the
   token it just minted straight into the response. The `POST /sessions` response shape does
   not change, so the frontend and Swagger contract stay the same.
3. `session.service.spec.ts` asserts that the token is in the response and **not** in what was
   handed to `repository.create`.
4. Existing rows keep their (expired) tokens until removed. Mongoose ignores fields that are no
   longer in the schema, so nothing breaks. A one-off cleanup, run by the owner against each
   database, removes them:

   ```js
   db.sessions.updateMany({ participantToken: { $exists: true } }, { $unset: { participantToken: "" } })
   ```

   It is not run from the app: a startup migration is more machinery than one `updateMany`
   that only has to run once per environment.

**Frontend (`portvilla-LE`): a stale or late token no longer strands the landing page.**

5. `useLiveKitSession` holds the token in state, so a mint that returns after the orb appears
   joins immediately.
6. A failed join drops the token and mints a new one, and the next join uses it. That covers an
   expired token and any other one-off rejection, with no copy of the TTL in the frontend.
   It re-mints at most twice per page load (`MAX_REMINTS`), so a LiveKit outage cannot
   turn into a loop of mints and PENDING rows.
   The portfolio page mints on click and joins straight away, so it needs no change.

## Alternatives Considered

| Option | Pros | Cons |
|--------|------|------|
| **Don't store it; pass it from mint to response (chosen)** | Nothing to leak; one-line contract change inside the service; response unchanged | Old rows need a one-off `$unset` |
| Store a hash of the token | Could verify a token later | Nothing verifies tokens here: LiveKit does. Pure ceremony |
| Encrypt it at rest | Keeps the field | Crypto and key handling for a value nobody reads |
| Cut the TTL further, to 2–5 minutes | Even smaller window | The landing page's pre-mint already outlives 10 minutes for slow scrollers; a shorter TTL only makes re-minting more common. 10 minutes also feeds `openWindowStart`, which the budget reservation depends on |
| Return `expiresAt` and have the frontend re-mint before it expires | Avoids one failed join | A new response field and a clock comparison on the client, to save one fast 401. Retry-on-failure handles every cause |
| Mint only when the orb appears | No stale tokens at all | Adds the mint round trip to the first greeting, which the pre-mint exists to hide |
| A startup migration that unsets old tokens | Automatic | Runs on every boot to do a one-time job |

## Consequences

- A database leak no longer contains working LiveKit credentials, live or recently expired.
- `sessions` documents get smaller. No index used the field.
- Owner follow-up: run the `$unset` above once against production (and any staging database).
  Until then the old rows hold only expired tokens.
- `docs/plan/PLAN.md`'s session field list and the 2026-06-14 session-module doc stop matching.
  Both get a line pointing here.
- On the landing page, a visitor who comes back to a tab after 10+ minutes costs one extra
  guest mint and one failed join attempt (a quick 401 from LiveKit) before the agent joins.
  Each mint also leaves a PENDING row behind. That row falls out of the open window after
  `openWindowStart`, as it does today.

## Verification (2026-12-08)

- `pnpm test -- src/session`: 40 passed, including a new case per session type asserting the
  token is in the response and in nothing handed to `repository.create`.
- Built API against a throwaway `mongo:7` on `127.0.0.1:27019`: `POST /api/v1/session`
  `{"type":"guest"}` returned a JWT, and the stored row's keys were `type, status, roomName,
  participantIdentity, agentName, agentDispatchMetadata` plus timestamps; no token.
- The `$unset` above, run against an old-style row there, removed the token (1 modified, 0 left).
- Frontend: `tsc`, eslint and `npm run build` clean. The expired-token re-mint was not
  exercised live: that needs a real join against LiveKit.
