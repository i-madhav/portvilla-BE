# Fix production portfolio slides

## Status
Accepted (owner, 2026-12-10)

## Context

On production, a visitor's portfolio call either finds no agent or finds one with no
slides. Investigated 2026-12-10. There are three independent faults, and all three must be
fixed before a production portfolio call shows slides.

1. **Production backend has not deployed since 22 August.** Cloud Run still serves
   revision `portvilla-be-00008-lph` (2026-08-22). Every deploy since then failed:
   revision `00012-xhw` (the 30 November merge of PR #1) logs
   `TypeError: Configuration key "AGENT_SERVICE_TOKEN" does not exist` and exits, so the
   startup probe on 8080 fails. `AGENT_SERVICE_TOKEN` became a `getOrThrow` key on
   31 August (`8a3f8bc`), and the Secret Manager secret `DEV-PORTVILLA-BE-SECRETS`
   (latest version 3, 2026-07-11) never got it. It is the only boot-required key that is
   missing. As a result, production has no `GET /agent/context/:username` route at all
   (`Cannot GET`).
2. **The cloud agent cannot authenticate to the backend.** LiveKit Cloud agent
   `CA_JEx6aKJ7MBuT` has only the secrets `LIST` and `BACKEND_URL`. Without
   `AGENT_SERVICE_TOKEN`, the worker skips the fetch and runs on an empty catalog. Its log
   reads `AGENT_SERVICE_TOKEN not set … using an empty catalog`, `slides=0`. The deploy
   workflow rewrites these from the GitHub secret `SECRET_LIST`, so a fix made only in
   LiveKit is overwritten on the next push. (A secret named `LIST` suggests `SECRET_LIST`
   is malformed, for example it starts with `SECRET_LIST=`.)
3. **No cloud agent answers portfolio dispatches.** The backend dispatches portfolio
   sessions to `portvilla-portfolio` (`AgentName.PORTFOLIO`). Only `portvilla-intro` is
   deployed: the second agent (Option A, decision 0002) needs `livekit.portfolio.toml`
   and a paid LiveKit plan, and was never created. Since the 2026-12-09 agent deploy, the
   one worker routes on `profile_username` in the dispatch metadata, so it can already
   serve portfolio jobs under the `portvilla-intro` name.

The local demo on 2026-12-09/10 proved the chain works when all three are in place: a
worker with the token and a reachable backend loaded 18 slides for `shelfnote`.

## Decision

Fix all three, in this order:

1. **Secret.** Generate a new random `AGENT_SERVICE_TOKEN` (48 chars) and add it as
   version 4 of `DEV-PORTVILLA-BE-SECRETS` (version 3 plus one line). Never print it.
2. **Dispatch (Option B for now).** Portfolio sessions dispatch to
   `AgentName.WELCOME` (`portvilla-intro`). `AgentName.PORTFOLIO` stays in the enum
   because existing session rows store it. This is a one-line change in
   `session.service.ts` plus its spec, shipped as a PR onto `main`. Option A remains the
   target once the paid plan exists; reverting is the same one line.
3. **Backend deploy.** Merging that PR to `main` triggers `deploy.yml`, which deploys
   `main` (PR #1 + this change) with the new secret. PRs #2 and #3 are not included.
4. **Agent secrets.** Rewrite the GitHub secret `SECRET_LIST` as
   `BACKEND_URL=<prod>/api/v1,AGENT_SERVICE_TOKEN=<same token>`, then rerun the agent
   deploy so LiveKit gets both.
5. **Verify.** `GET /api/v1/agent/context/<a real public username>` with the token
   returns slides. A portfolio session's token dispatches `portvilla-intro` with
   `profile_username`. The owner makes one live call.

## Alternatives Considered

| Option | Pros | Cons |
|--------|------|------|
| B: one agent name for both (chosen now) | Free; one-line change; worker already routes on metadata | Intro and portfolio share one deployment's capacity and cold start |
| A: create `portvilla-portfolio` agent | Matches decision 0002; isolated scaling | Needs a paid LiveKit plan first; owner action |
| Only add the secret, no dispatch change | Smallest change | Portfolio calls still find no agent |
| Deploy the working-tree branch (`feat/health-and-sentry` + uncommitted work) | Brings health, Sentry, December fixes | Unreviewed, mixes many changes; owed prod migrations (`$unset participantToken`, retired LLM ids) |

## Consequences

- Production jumps from the 22 August build to `main` (30 November). That brings the
  profile schema refactor, the media module, the image sniffer and session gating
  (public profiles only, 5/min). **Not checked:** whether existing production profiles fit
  the 31 August schema, because reading the production database was not permitted from
  the assistant's session. The owner should check, or accept the risk, before merging.
- The production frontend must speak the `main` API. If it is on an August build too, it
  needs a redeploy.
- Asset uploads stay disabled in production (R2 not configured). This is logged, not fatal.
- A rollback is `gcloud run services update-traffic portvilla-be --to-revisions
  portvilla-be-00008-lph=100`.
- Follow-up: Option A when the plan is upgraded. Fix the `LIST` secret name. Merge
  PRs #2 and #3 separately.
