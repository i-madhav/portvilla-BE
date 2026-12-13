import {
  AGENT_BUSY,
  DAILY_CAPACITY_REACHED,
  DEFAULT_MONTHLY_MINUTES_PER_PROFILE,
  DEFAULT_PLATFORM_DAILY_MINUTES,
  DEFAULT_SESSION_MAX_MINUTES,
  MINUTE_BUDGET_EXHAUSTED,
  agentBusyBody,
  budgetVerdict,
  dailyCapacityReachedBody,
  dayStartUtc,
  isBudgetExhausted,
  minuteBudgetExhaustedBody,
  minutesUsed,
  monthStartUtc,
  nextDayStartUtc,
  nextMonthStartUtc,
  openWindowStart,
  parseMonthlyMinuteBudget,
  parsePlatformDailyMinutes,
  parseSessionMaxMinutes,
  spentTodaySec,
} from './minute-budget';

const MIN = 60;

describe('parseMonthlyMinuteBudget', () => {
  it('falls back to the default when unset or blank', () => {
    expect(parseMonthlyMinuteBudget(undefined)).toBe(
      DEFAULT_MONTHLY_MINUTES_PER_PROFILE,
    );
    expect(parseMonthlyMinuteBudget('')).toBe(
      DEFAULT_MONTHLY_MINUTES_PER_PROFILE,
    );
    expect(parseMonthlyMinuteBudget('   ')).toBe(
      DEFAULT_MONTHLY_MINUTES_PER_PROFILE,
    );
  });

  it('treats 0 as unlimited', () => {
    expect(parseMonthlyMinuteBudget('0')).toBeNull();
  });

  it('accepts a positive integer, tolerating whitespace', () => {
    expect(parseMonthlyMinuteBudget(' 300 ')).toBe(300);
  });

  it('refuses anything that is not a non-negative integer', () => {
    for (const bad of ['abc', '-5', '1.5', '10m']) {
      expect(() => parseMonthlyMinuteBudget(bad)).toThrow(
        /MONTHLY_MINUTES_PER_PROFILE/,
      );
    }
  });
});

describe('month window (UTC)', () => {
  it('starts at the first of the current month', () => {
    const now = new Date('2026-09-13T18:45:00.000Z');
    expect(monthStartUtc(now).toISOString()).toBe('2026-09-01T00:00:00.000Z');
    expect(nextMonthStartUtc(now).toISOString()).toBe(
      '2026-10-01T00:00:00.000Z',
    );
  });

  it('rolls the year over in December', () => {
    const now = new Date('2026-12-31T23:59:59.000Z');
    expect(nextMonthStartUtc(now).toISOString()).toBe(
      '2027-01-01T00:00:00.000Z',
    );
  });

  it('is not fooled by local time near the boundary', () => {
    // 2026-09-30 23:30 UTC is already October in UTC+1; the budget must not be.
    const now = new Date('2026-09-30T23:30:00.000Z');
    expect(monthStartUtc(now).toISOString()).toBe('2026-09-01T00:00:00.000Z');
  });
});

describe('minutesUsed', () => {
  it('rounds partial minutes up', () => {
    expect(minutesUsed(0)).toBe(0);
    expect(minutesUsed(1)).toBe(1);
    expect(minutesUsed(60)).toBe(1);
    expect(minutesUsed(61)).toBe(2);
  });

  it('never goes negative on a clock skew', () => {
    expect(minutesUsed(-30)).toBe(0);
  });
});

describe('isBudgetExhausted', () => {
  it('is never exhausted when unlimited', () => {
    expect(isBudgetExhausted(1_000_000, null)).toBe(false);
  });

  it('exhausts at the budget, not one minute over', () => {
    expect(isBudgetExhausted(119 * 60, 120)).toBe(false);
    expect(isBudgetExhausted(119 * 60 + 1, 120)).toBe(true); // rounds up to 120
    expect(isBudgetExhausted(120 * 60, 120)).toBe(true);
  });
});

describe('minuteBudgetExhaustedBody', () => {
  it('carries the stable code and the refill time', () => {
    const body = minuteBudgetExhaustedBody(
      new Date('2026-09-13T10:00:00.000Z'),
    );
    expect(body.statusCode).toBe(429);
    expect(body.code).toBe(MINUTE_BUDGET_EXHAUSTED);
    expect(body.resetsAt).toBe('2026-10-01T00:00:00.000Z');
    expect(body.message).toMatch(/conversation time/);
  });
});

describe('parsePlatformDailyMinutes', () => {
  it('uses the same rule as the monthly budget, with its own default and name', () => {
    expect(parsePlatformDailyMinutes(undefined)).toBe(
      DEFAULT_PLATFORM_DAILY_MINUTES,
    );
    expect(parsePlatformDailyMinutes('0')).toBeNull();
    expect(parsePlatformDailyMinutes('900')).toBe(900);
    expect(() => parsePlatformDailyMinutes('lots')).toThrow(
      /PLATFORM_DAILY_MINUTES/,
    );
  });
});

describe('parseSessionMaxMinutes', () => {
  it('defaults to the worker default and accepts fractions like the worker', () => {
    expect(parseSessionMaxMinutes(undefined)).toBe(DEFAULT_SESSION_MAX_MINUTES);
    expect(parseSessionMaxMinutes('7.5')).toBe(7.5);
  });

  it('refuses zero, negatives and words: a session cannot be unlimited', () => {
    for (const bad of ['0', '-1', 'ten']) {
      expect(() => parseSessionMaxMinutes(bad)).toThrow(/SESSION_MAX_MINUTES/);
    }
  });
});

describe('day and open windows (UTC)', () => {
  it('starts the day at 00:00 UTC and rolls the month over', () => {
    const now = new Date('2026-12-31T23:30:00.000Z');
    expect(dayStartUtc(now).toISOString()).toBe('2026-12-31T00:00:00.000Z');
    expect(nextDayStartUtc(now).toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });

  it('reaches back token life + session cap + slack', () => {
    const now = new Date('2026-12-07T12:00:00.000Z');
    // 10 min token + 10 min cap + 5 min slack.
    expect(openWindowStart(now, 10).toISOString()).toBe(
      '2026-12-07T11:35:00.000Z',
    );
  });
});

describe('budgetVerdict', () => {
  it('is always ok when unlimited', () => {
    expect(budgetVerdict(10_000 * MIN, 50, null, 10)).toBe('ok');
  });

  it('is exhausted on ended minutes alone, whatever is open', () => {
    expect(budgetVerdict(120 * MIN, 0, 120, 10)).toBe('exhausted');
  });

  it('is busy when only the open sessions push it over', () => {
    // 12 sessions running at once on a fresh month: the gap this rule closes.
    expect(budgetVerdict(0, 12, 120, 10)).toBe('busy');
    expect(budgetVerdict(0, 11, 120, 10)).toBe('ok');
    expect(budgetVerdict(112 * MIN, 1, 120, 10)).toBe('busy');
  });

  it('still lets the last session of the month start', () => {
    expect(budgetVerdict(115 * MIN, 0, 120, 10)).toBe('ok');
  });
});

describe('spentTodaySec', () => {
  const now = new Date('2026-12-07T12:00:00.000Z');
  const minutesAgo = (m: number) => new Date(now.getTime() - m * MIN * 1000);

  it('adds what live sessions have run so far to the ended time', () => {
    expect(spentTodaySec(30 * MIN, [minutesAgo(2), minutesAgo(3)], now, 10)).toBe(
      35 * MIN,
    );
  });

  it('counts a live session for no more than the cap', () => {
    expect(spentTodaySec(0, [minutesAgo(20)], now, 10)).toBe(10 * MIN);
  });

  it('ignores a start in the future (clock skew)', () => {
    expect(spentTodaySec(0, [minutesAgo(-1)], now, 10)).toBe(0);
  });
});

describe('the temporary refusals', () => {
  it('AGENT_BUSY says when to retry', () => {
    const body = agentBusyBody(10);
    expect(body).toMatchObject({ statusCode: 429, code: AGENT_BUSY });
    expect(body.retryAfterSec).toBe(600);
  });

  it('DAILY_CAPACITY_REACHED says when the ceiling resets', () => {
    const body = dailyCapacityReachedBody(new Date('2026-12-07T15:00:00.000Z'));
    expect(body).toMatchObject({ statusCode: 429, code: DAILY_CAPACITY_REACHED });
    expect(body.resetsAt).toBe('2026-12-08T00:00:00.000Z');
  });
});
