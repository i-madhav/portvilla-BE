import { HttpException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  ProfileVisibility,
  type IProfileRecord,
} from '../profile/domain/profile.interface';
import type { IProfileRepository } from '../profile/domain/profile-repository.interface';

import { AgentName, SessionType } from './domain/session.interface';
import type {
  CreateSessionData,
  DurationStats,
  ISessionRepository,
} from './domain/session-repository.interface';
import type { ISessionRecord } from './domain/session.interface';
import { SessionService } from './session.service';

// ─── Fakes ────────────────────────────────────────────────────────────────────

/** Only the fields `createUserSession` reads; the rest of the record is irrelevant here. */
function aProfile(
  username: string,
  visibility: ProfileVisibility,
): IProfileRecord {
  return { id: `id-${username}`, username, visibility } as IProfileRecord;
}

class FakeProfiles {
  constructor(private readonly rows: IProfileRecord[]) {}
  findByUsername(username: string): Promise<IProfileRecord | null> {
    return Promise.resolve(
      this.rows.find((r) => r.username === username) ?? null,
    );
  }
}

interface FakeSpend {
  /** Ended seconds this month for the profile. */
  usedSec?: number;
  /** PENDING/ACTIVE sessions of the profile in the open window. */
  open?: number;
  /** Ended seconds today across the platform. */
  platformEndedSec?: number;
  /** Start times of ACTIVE sessions across the platform. */
  activeSince?: Date[];
}

class FakeSessions {
  readonly created: CreateSessionData[] = [];
  durationQueries = 0;
  private readonly usedSec: number;
  private readonly open: number;
  private readonly platformEndedSec: number;
  private readonly activeSince: Date[];

  constructor(spend: FakeSpend | number = {}) {
    const s = typeof spend === 'number' ? { usedSec: spend } : spend;
    this.usedSec = s.usedSec ?? 0;
    this.open = s.open ?? 0;
    this.platformEndedSec = s.platformEndedSec ?? 0;
    this.activeSince = s.activeSince ?? [];
  }

  countByProfile(): Promise<number> {
    return Promise.resolve(this.open);
  }
  durationStatsSince(): Promise<DurationStats> {
    return Promise.resolve({
      endedCount: 1,
      totalDurationSec: this.platformEndedSec,
    });
  }
  activeStartTimesSince(): Promise<Date[]> {
    return Promise.resolve(this.activeSince);
  }

  create(data: CreateSessionData): Promise<ISessionRecord> {
    this.created.push(data);
    const now = new Date();
    return Promise.resolve({
      ...data,
      id: `session-${this.created.length}`,
      createdAt: now,
      updatedAt: now,
    });
  }
  durationStatsByProfile(): Promise<DurationStats> {
    this.durationQueries += 1;
    return Promise.resolve({ endedCount: 1, totalDurationSec: this.usedSec });
  }
}

const PROFILES = [
  aProfile('open', ProfileVisibility.PUBLIC),
  aProfile('hidden', ProfileVisibility.PRIVATE),
  aProfile('locked', ProfileVisibility.PROTECTED),
];

function makeService(
  sessions: FakeSessions,
  env: Record<string, string> = {},
): SessionService {
  const config = new ConfigService({
    LIVEKIT_URL: 'wss://test.livekit.cloud',
    LIVEKIT_API_KEY: 'test-key',
    LIVEKIT_API_SECRET: 'test-secret-that-is-long-enough-for-hs256',
    ...env,
  });
  return new SessionService(
    sessions as unknown as ISessionRepository,
    new FakeProfiles(PROFILES) as unknown as IProfileRepository,
    config,
  );
}

async function refusal(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (err) {
    return err as HttpException;
  }
  throw new Error('expected the call to be refused');
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('SessionService.createSession — visibility gate', () => {
  it('mints a portfolio session for a public profile', async () => {
    const sessions = new FakeSessions();
    const res = await makeService(sessions).createSession({
      type: SessionType.USER,
      profileUsername: 'open',
    });

    expect(res.agentName).toBe(AgentName.PORTFOLIO);
    expect(res.participantToken).toEqual(expect.any(String));
    expect(sessions.created).toHaveLength(1);
    expect(sessions.created[0].profileId).toBe('id-open');
  });

  it.each([
    ['portfolio', { type: SessionType.USER, profileUsername: 'open' }],
    ['guest', { type: SessionType.GUEST }],
  ] as const)(
    'returns the %s token but never hands it to the repository',
    async (_kind, dto) => {
      const sessions = new FakeSessions();
      const res = await makeService(sessions).createSession(dto);

      expect(res.participantToken.split('.')).toHaveLength(3); // a JWT
      expect(JSON.stringify(sessions.created)).not.toContain(
        res.participantToken,
      );
    },
  );

  it.each(['hidden', 'locked', 'nobody'])(
    'refuses "%s" with the same 404 as an unknown username, and writes nothing',
    async (username) => {
      const sessions = new FakeSessions();
      const err = await refusal(
        makeService(sessions, {
          MONTHLY_MINUTES_PER_PROFILE: '60',
        }).createSession({ type: SessionType.USER, profileUsername: username }),
      );

      expect(err).toBeInstanceOf(NotFoundException);
      expect(err.getResponse()).toEqual(
        new NotFoundException('Profile not found.').getResponse(),
      );
      expect(sessions.created).toHaveLength(0);
      // Refused before the budget query, so a refusal costs no aggregate.
      expect(sessions.durationQueries).toBe(0);
    },
  );

  it('still applies the minute budget to a public profile', async () => {
    const sessions = new FakeSessions(60 * 60);
    const err = await refusal(
      makeService(sessions, {
        MONTHLY_MINUTES_PER_PROFILE: '60',
      }).createSession({
        type: SessionType.USER,
        profileUsername: 'open',
      }),
    );

    expect(err.getStatus()).toBe(429);
    expect(sessions.created).toHaveLength(0);
  });

  it('gives guest sessions no monthly budget', async () => {
    const sessions = new FakeSessions({ usedSec: 10_000 * 60, open: 99 });
    const res = await makeService(sessions).createSession({
      type: SessionType.GUEST,
    });

    expect(res.agentName).toBe(AgentName.WELCOME);
    expect(sessions.created).toHaveLength(1);
    expect(sessions.durationQueries).toBe(0);
  });
});

function bodyOf(err: HttpException): { code?: string } {
  return err.getResponse() as { code?: string };
}

describe('SessionService.createSession — spend limits', () => {
  const portfolio = { type: SessionType.USER, profileUsername: 'open' };

  it('answers AGENT_BUSY when open sessions would pass the month', async () => {
    const sessions = new FakeSessions({ usedSec: 0, open: 12 });
    const err = await refusal(makeService(sessions).createSession(portfolio));

    expect(err.getStatus()).toBe(429);
    expect(bodyOf(err).code).toBe('AGENT_BUSY');
    expect(sessions.created).toHaveLength(0);
  });

  it('answers MINUTE_BUDGET_EXHAUSTED when ended minutes alone are over', async () => {
    const sessions = new FakeSessions({ usedSec: 120 * 60, open: 0 });
    const err = await refusal(makeService(sessions).createSession(portfolio));

    expect(bodyOf(err).code).toBe('MINUTE_BUDGET_EXHAUSTED');
  });

  it('reads the reservation size from SESSION_MAX_MINUTES', async () => {
    // 12 open × 5 min = 60 < 120: fine with a shorter cap.
    const sessions = new FakeSessions({ open: 12 });
    await makeService(sessions, { SESSION_MAX_MINUTES: '5' }).createSession(
      portfolio,
    );

    expect(sessions.created).toHaveLength(1);
  });

  it.each([
    ['guest', { type: SessionType.GUEST }],
    ['portfolio', portfolio],
  ])(
    'refuses a %s mint once the platform has spent its day',
    async (_kind, dto) => {
      const sessions = new FakeSessions({
        platformEndedSec: 590 * 60,
        activeSince: [new Date(Date.now() - 10 * 60 * 1000)],
      });
      const err = await refusal(makeService(sessions).createSession(dto));

      expect(err.getStatus()).toBe(429);
      expect(bodyOf(err).code).toBe('DAILY_CAPACITY_REACHED');
      expect(sessions.created).toHaveLength(0);
    },
  );

  it('turns the daily ceiling off with PLATFORM_DAILY_MINUTES=0', async () => {
    const sessions = new FakeSessions({ platformEndedSec: 10_000 * 60 });
    await makeService(sessions, { PLATFORM_DAILY_MINUTES: '0' }).createSession({
      type: SessionType.GUEST,
    });

    expect(sessions.created).toHaveLength(1);
  });
});
