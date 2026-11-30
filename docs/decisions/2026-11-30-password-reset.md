# Password reset by emailed link

## Status
Accepted (2026-11-30, owner: "Yes, go ahead")

Launch plan item **0.6** (`/Volumes/Seagate/portvilla/docs/plan/launch/plan.md`).

## Context
There is no way back into an account whose password is forgotten. The frontend has both
screens already, but they are fake: `ForgotPassword.tsx` shows "check your email" without
calling anything, and `ResetPassword.tsx` reads `?token=` from the URL and shows success
without calling anything. The screens are written for a **link** carrying a token, not a
typed code.

What exists to build on:
- `OtpPurpose` OTPs (6 digits, bcrypt-hashed, `OTP_EXPIRY_MINUTES`) for email verification
  and passwordless login. `validateOtp` has **no attempt limit**, so a 6-digit code is only
  as strong as the 100/min global throttle. That is a weak base for a credential that takes
  over an account.
- `MailService` (nodemailer over SMTP) with one template, the OTP email.
- `refreshTokenHash` on the user: setting it to `null` revokes every session (logout does this).
- No setting tells the backend where the frontend lives, so it cannot build a link today.

## Decision
1. **Endpoints** (in `AuthController`, Swagger in `auth.swagger.ts`):
   - `POST /auth/password/forgot` `{ email }` → always `200 { message: "If an account exists
     for that email, a reset link is on its way." }`, whether or not the email is registered.
     Throttled to 5 per 15 minutes per IP.
   - `POST /auth/password/reset` `{ token, password }` → `200 { message }` on success;
     `422 "This reset link is invalid or has expired."` for a wrong, used or expired token
     (one message for all three). Throttled to 10 per minute per IP. `password` uses the same
     validation as `RegisterDto`.
2. **Token.** 32 random bytes (`crypto.randomBytes`), base64url, so there is nothing to
   brute-force and no attempt counter is needed. Only its **SHA-256** is stored (a slow hash
   buys nothing for a 256-bit random value, and SHA-256 lets the reset look the user up by
   hash). It lives on the user as `passwordResetTokenHash` + `passwordResetExpiresAt`
   (30 minutes); a new request replaces the old token, so only the latest link works.
   `toRecord()` drops both fields like the other secrets; the repository gets
   `setPasswordResetToken`, `findByPasswordResetTokenHash` and `resetPassword`.
3. **Reset, in one repository write:** set the new bcrypt `passwordHash`, clear the reset
   token (single use), set `refreshTokenHash` to `null` (every existing session is signed
   out), and set `isEmailVerified: true` (opening the link proves the inbox is theirs; without
   this, an unverified user would reset and still be locked out by `login`).
4. **Same response for unknown emails, in content and in time.** `forgot` looks the user
   up, stores the token and starts the email, but does **not await** the SMTP send: the
   response returns after the lookup and the token write, so a registered email is at most a
   database write slower than an unknown one (measured locally: 14 ms vs 8 ms), not an SMTP
   round trip (seconds). A send failure is logged at ERROR (user id only, never the token).
5. **Link.** `${APP_BASE_URL}/reset-password?token=…`. `APP_BASE_URL` is a new, optional env
   var; unset, it defaults to `https://portvilla.vercel.app` (the production frontend) so a
   deploy without the new secret still sends working links. A new `buildPasswordResetEmailHtml`
   template in `mail/templates/`, styled like the OTP email, says the link expires in 30
   minutes and that ignoring it changes nothing.
6. **Frontend.** `ForgotPassword` calls `forgot` (shows the same confirmation either way,
   an error only for a network or 429 failure); `ResetPassword` calls `reset` and shows the
   API's error for a bad token, then sends the user to sign in.

## Alternatives Considered
| Option | Pros | Cons |
|--------|------|------|
| Emailed link with a 256-bit token (chosen) | Matches the existing screens; no brute-force surface; one click | Needs `APP_BASE_URL`; link previews in some mail clients can open it (harmless: opening the page does not consume the token, only submitting does) |
| Reuse the OTP system with a `PASSWORD_RESET` purpose | Least new code | 6-digit code with no attempt limit guards account takeover; screens would need a code field |
| Separate `password_resets` collection | Keeps the user document small | More code (schema, repo, TTL) for one token per user; the user doc already carries `refreshTokenHash` the same way |
| Await the email send in `forgot` | Surfaces SMTP failures to the caller | Response time reveals whether the email is registered (send takes seconds) |
| bcrypt the token | Consistent with OTPs | Cannot look up by hash, so the link would also need the email; no security gain for a random 256-bit value |

## Consequences
- Production needs nothing new to work (the default link base is the live frontend), but
  `APP_BASE_URL` should be set explicitly once `portvilla.in` is live.
- A reset signs the user out everywhere, as the plan asks.
- Existing routes still reveal whether an email is registered (`login`, `login/otp/request`,
  `resend-otp` answer 404 for unknown emails). Out of scope here; noted for Phase 1.
- Tests: a new `auth/auth.service.password-reset.spec.ts` with hand-built fakes covers: unknown
  email → same message, no token, no mail; known → token stored hashed (never plain), mail
  sent with a link holding the plain token; reset with the right token → new password
  verifies, token cleared, refresh hash null, email verified; reused, wrong and expired
  tokens → the same 422. End to end: run locally with `MAIL_HOST` pointed at a local SMTP
  catcher (no real email leaves the machine), request a reset, take the link from the caught
  message, set a new password, log in with it, and see the old refresh token rejected. The
  plan's "a reset email arrives" in a real inbox is the owner's check after deploy.
