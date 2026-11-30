# Gate `POST /session` on visibility, and throttle it

## Status
Accepted (2026-11-30, owner: "Yes, go ahead")

Implements roadmap row **0b**
(`/Volumes/Seagate/portvilla/docs/decisions/2026-09-06-product-assessment-and-roadmap.md` →
*Phase 0b*) and launch plan item **0.5** (`/Volumes/Seagate/portvilla/docs/plan/launch/plan.md`).

## Context
`POST /session` with `type: "user"` mints a LiveKit room and dispatches the paid portfolio
agent for **any** existing username. It never checks visibility, so:

- a `private` profile, which the public page hides behind a 404, still gets a room, and its
  404 differs from an unknown username's (`No profile found for username "…"`), so the two
  can be told apart;
- a `protected` profile gets a room whose agent then receives a 404 from
  `GET /agent/context/:username` (`AgentService.getContext` serves `public` only, because
  nothing in the dispatch proves the visitor passed the password gate). The visitor pays a
  cold start to reach an agent with nothing to say;
- the only limit is the global 100 requests/min per IP, so one script can mint rooms and
  agent dispatches in a loop. The monthly minute budget
  (`2026-09-13-session-cost-guards.md`) counts only ENDED minutes, so it does not stop a
  mint loop.

## Decision
1. **Visibility gate.** `SessionService.createUserSession` applies the agent-context rule:
   only `ProfileVisibility.PUBLIC` gets a session. A missing, `private` or `protected`
   profile gets `404 { message: "Profile not found." }`, the same body
   `AgentService.getContext` and the public-profile routes use, so the response distinguishes
   none of them. The refusal is logged at WARN with the username and the reason (no secrets).
   The check runs before the minute-budget query and before any token is minted.
2. **Throttle.** `@Throttle({ default: { limit: 5, ttl: 60_000 } })` on `POST /session`
   (per IP, via the existing global `ThrottlerGuard`; `req.ip` is correct behind Cloud Run
   because `main.ts` sets `trust proxy`). The webhook keeps `@SkipThrottle()`. The limit
   and window are exported constants from the controller so the spec asserts the same
   numbers the decorator uses.
3. **Swagger** for `POST /session`: the 404 now reads "unknown, private or protected", and
   the 429 mentions the 5/min limit.

## Alternatives Considered
| Option | Pros | Cons |
|--------|------|------|
| Gate `public` only (chosen) | Same rule as the agent context; no room for a session that can only fail | Protected profiles have no voice until an unlock proof exists (roadmap 2d) |
| Allow `protected` with the unlock password in the request | Voice on protected profiles | The agent context still 404s it; needs a signed unlock proof in the dispatch metadata, which is 2d's design, not this one |
| 403 for private/protected | Clearer to the owner | Leaks that the username exists; the public routes deliberately answer 404 |
| Throttle only `type: "user"` | Landing-page intro unaffected | Needs a custom guard; the guest intro dispatches a paid agent too, so the same limit is right |
| Per-profile throttle instead of per-IP | Protects one owner's minutes | Lets one IP fan out over many profiles; the minute budget already covers per-profile spend |

## Consequences
- A protected profile's visitors get a 404 from "Talk"; the FE already treats a failed
  session as unavailable. Revisit with roadmap 2d.
- A sixth "talk" click within a minute from one IP gets a plain 429 (no `code`), which the FE
  shows as a generic failure, not as the minute-budget "resting" state. Acceptable for a
  limit a real visitor will not hit.
- The throttler is in-memory per Cloud Run instance, so the effective limit is 5/min per
  instance per IP. Fine at today's scale; a shared store is a Phase 1+ item if instances grow.
- Tests: a new `session/session.service.spec.ts` covers public → minted, private/protected/
  unknown → identical 404 with no token minted and no session written. The throttle is
  checked end-to-end against a local build (six `POST /session` in a minute → the sixth 429)
  and the ledger records the output, since the suites deliberately avoid the Nest testing
  module.
