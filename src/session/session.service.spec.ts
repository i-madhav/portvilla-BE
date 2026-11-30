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

class FakeSessions {
  readonly created: CreateSessionData[] = [];
  durationQueries = 0;
  constructor(private readonly usedSec = 0) {}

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

  it('leaves guest sessions ungated', async () => {
    const sessions = new FakeSessions();
    const res = await makeService(sessions).createSession({
      type: SessionType.GUEST,
    });

    expect(res.agentName).toBe(AgentName.WELCOME);
    expect(sessions.created).toHaveLength(1);
  });
});
