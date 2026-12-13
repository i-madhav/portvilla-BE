/**
 * The backend's session spend limits: the monthly minute budget per profile and
 * the platform's daily ceiling.
 *
 * Pure on purpose: parsing the env values, finding the time windows, deciding
 * "exhausted", "busy" or "full", and shaping each refusal are all things a test
 * can pin down without Mongo or Nest. The service does the I/O and calls in here.
 *
 * Decisions: docs/decisions/2026-09-13-session-cost-guards.md,
 * docs/decisions/2026-12-07-session-spend-reservation-and-daily-ceiling.md
 */

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export const MONTHLY_MINUTES_ENV = 'MONTHLY_MINUTES_PER_PROFILE';
export const DEFAULT_MONTHLY_MINUTES_PER_PROFILE = 120;

export const PLATFORM_DAILY_MINUTES_ENV = 'PLATFORM_DAILY_MINUTES';
export const DEFAULT_PLATFORM_DAILY_MINUTES = 600;

/** Same name and default as the worker's hard cap, so one value can serve both. */
export const SESSION_MAX_MINUTES_ENV = 'SESSION_MAX_MINUTES';
export const DEFAULT_SESSION_MAX_MINUTES = 10;

/**
 * How long a minted token can still be used to connect. LiveKit refreshes the
 * tokens of connected participants itself, so this bounds only the first join.
 */
export const SESSION_TOKEN_TTL_MINUTES = 10;

/** Webhook slack: how late `room_finished` may land after the worker's cap. */
const OPEN_WINDOW_SLACK_MINUTES = 5;

/** Stable codes the frontend branches on — a throttler 429 has no `code`. */
export const MINUTE_BUDGET_EXHAUSTED = 'MINUTE_BUDGET_EXHAUSTED';
export const AGENT_BUSY = 'AGENT_BUSY';
export const DAILY_CAPACITY_REACHED = 'DAILY_CAPACITY_REACHED';

/** `null` means unlimited. */
export type MinuteBudget = number | null;

// ─── Parsing ────────────────────────────────────────────────────────────────

/**
 * Unset → the default. `0` → unlimited (the documented escape hatch for the
 * owner's own environment). Anything else that is not a non-negative integer is
 * a misconfiguration and must fail boot rather than silently run unguarded.
 */
function parseMinuteLimit(
  envName: string,
  raw: string | undefined,
  fallback: number,
): MinuteBudget {
  const trimmed = raw?.trim();
  if (trimmed === undefined || trimmed === '') return fallback;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `${envName} must be a non-negative integer (0 = unlimited); got "${raw}".`,
    );
  }
  const minutes = Number(trimmed);
  return minutes === 0 ? null : minutes;
}

export function parseMonthlyMinuteBudget(
  raw: string | undefined,
): MinuteBudget {
  return parseMinuteLimit(
    MONTHLY_MINUTES_ENV,
    raw,
    DEFAULT_MONTHLY_MINUTES_PER_PROFILE,
  );
}

export function parsePlatformDailyMinutes(
  raw: string | undefined,
): MinuteBudget {
  return parseMinuteLimit(
    PLATFORM_DAILY_MINUTES_ENV,
    raw,
    DEFAULT_PLATFORM_DAILY_MINUTES,
  );
}

/** The worker reads the same variable as a float, so a fraction is allowed; unlimited is not. */
export function parseSessionMaxMinutes(raw: string | undefined): number {
  const trimmed = raw?.trim();
  if (trimmed === undefined || trimmed === '')
    return DEFAULT_SESSION_MAX_MINUTES;
  const minutes = Number(trimmed);
  if (!Number.isFinite(minutes) || minutes <= 0) {
    throw new Error(
      `${SESSION_MAX_MINUTES_ENV} must be a positive number of minutes; got "${raw}".`,
    );
  }
  return minutes;
}

// ─── Windows ────────────────────────────────────────────────────────────────

/** Budgets reset on the first of the month, UTC — one clock for every profile. */
export function monthStartUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export function nextMonthStartUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/** The platform ceiling resets at 00:00 UTC. */
export function dayStartUtc(now: Date): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
}

export function nextDayStartUtc(now: Date): Date {
  return new Date(dayStartUtc(now).getTime() + DAY_MS);
}

/**
 * The earliest `createdAt` of a session that can still cost money: one minted
 * at that moment could connect up to the token's end, run the full cap, and have
 * its `room_finished` arrive a little late. Anything older is either over or
 * never joined, so a lost webhook cannot reserve minutes forever.
 */
export function openWindowStart(now: Date, sessionMaxMinutes: number): Date {
  const minutes =
    SESSION_TOKEN_TTL_MINUTES + sessionMaxMinutes + OPEN_WINDOW_SLACK_MINUTES;
  return new Date(now.getTime() - minutes * MINUTE_MS);
}

// ─── Rules ──────────────────────────────────────────────────────────────────

/** Whole minutes consumed, rounded up — a 30-second session costs a minute. */
export function minutesUsed(totalDurationSec: number): number {
  return Math.ceil(Math.max(0, totalDurationSec) / 60);
}

export function isBudgetExhausted(
  totalDurationSec: number,
  budget: MinuteBudget,
): boolean {
  if (budget === null) return false;
  return minutesUsed(totalDurationSec) >= budget;
}

export type BudgetVerdict = 'ok' | 'exhausted' | 'busy';

/**
 * The monthly budget, with every open session reserving the full cap.
 *
 * `exhausted` is about ended minutes alone and lasts until the month turns.
 * `busy` means only the open sessions push it over, so it clears as they end.
 * The new session is not reserved before the check: as before, the last session
 * of a month may overshoot by at most one cap.
 */
export function budgetVerdict(
  endedSec: number,
  openSessions: number,
  budget: MinuteBudget,
  sessionMaxMinutes: number,
): BudgetVerdict {
  if (budget === null) return 'ok';
  const ended = minutesUsed(endedSec);
  if (ended >= budget) return 'exhausted';
  if (ended + openSessions * sessionMaxMinutes >= budget) return 'busy';
  return 'ok';
}

/**
 * Seconds the platform has spent today: ended sessions plus the time each live
 * one has run so far, capped at the session max (past that the worker has ended
 * it, whatever the webhook says). Time spent, not a worst-case reservation,
 * because a landing-page view mints a guest session that may last seconds.
 */
export function spentTodaySec(
  endedSec: number,
  activeSince: Date[],
  now: Date,
  sessionMaxMinutes: number,
): number {
  const capSec = sessionMaxMinutes * 60;
  const liveSec = activeSince.reduce((sum, startedAt) => {
    const ranSec = Math.max(0, (now.getTime() - startedAt.getTime()) / 1000);
    return sum + Math.min(ranSec, capSec);
  }, 0);
  return endedSec + liveSec;
}

// ─── Refusals ───────────────────────────────────────────────────────────────

export interface MinuteBudgetExhaustedBody {
  statusCode: 429;
  code: typeof MINUTE_BUDGET_EXHAUSTED;
  message: string;
  /** ISO timestamp of the next UTC month start, when the budget refills. */
  resetsAt: string;
}

export function minuteBudgetExhaustedBody(
  now: Date,
): MinuteBudgetExhaustedBody {
  return {
    statusCode: 429,
    code: MINUTE_BUDGET_EXHAUSTED,
    message: 'This agent has used its conversation time for the month.',
    resetsAt: nextMonthStartUtc(now).toISOString(),
  };
}

export interface AgentBusyBody {
  statusCode: 429;
  code: typeof AGENT_BUSY;
  message: string;
  /** The longest an open session can take to end and free its reservation. */
  retryAfterSec: number;
}

export function agentBusyBody(sessionMaxMinutes: number): AgentBusyBody {
  return {
    statusCode: 429,
    code: AGENT_BUSY,
    message: 'This agent is in other conversations right now.',
    retryAfterSec: Math.ceil(sessionMaxMinutes * 60),
  };
}

export interface DailyCapacityReachedBody {
  statusCode: 429;
  code: typeof DAILY_CAPACITY_REACHED;
  message: string;
  /** ISO timestamp of the next 00:00 UTC, when the ceiling resets. */
  resetsAt: string;
}

export function dailyCapacityReachedBody(
  now: Date,
): DailyCapacityReachedBody {
  return {
    statusCode: 429,
    code: DAILY_CAPACITY_REACHED,
    message: 'Voice conversations are paused for today.',
    resetsAt: nextDayStartUtc(now).toISOString(),
  };
}
