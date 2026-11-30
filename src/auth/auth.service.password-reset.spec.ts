import { UnprocessableEntityException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';

import type { MailService } from '../mail/mail.service';
import {
  AuthService,
  PASSWORD_RESET_INVALID,
  PASSWORD_RESET_TTL_MINUTES,
  hashResetToken,
} from './auth.service';
import type { IOtpRepository } from './domain/otp-repository.interface';
import type {
  CreateUserData,
  IUserRepository,
} from './domain/user-repository.interface';
import { UserRole, type IUserRecord } from './interfaces/user.interface';

// ─── Fakes ────────────────────────────────────────────────────────────────────

interface StoredUser extends IUserRecord {
  passwordResetTokenHash: string | null;
  passwordResetExpiresAt: Date | null;
}

/** In-memory users with the same reset semantics as the Mongo repository. */
class FakeUsers implements IUserRepository {
  readonly rows = new Map<string, StoredUser>();

  add(email: string, overrides: Partial<StoredUser> = {}): StoredUser {
    const now = new Date();
    const row: StoredUser = {
      id: `user-${this.rows.size + 1}`,
      email,
      passwordHash: 'old-hash',
      isEmailVerified: false,
      role: UserRole.USER,
      refreshTokenHash: 'live-refresh-hash',
      passwordResetTokenHash: null,
      passwordResetExpiresAt: null,
      createdAt: now,
      updatedAt: now,
      ...overrides,
    };
    this.rows.set(row.id, row);
    return row;
  }

  create(data: CreateUserData): Promise<IUserRecord> {
    return Promise.resolve(this.add(data.email, data));
  }
  findByEmail(email: string): Promise<IUserRecord | null> {
    const row = [...this.rows.values()].find(
      (r) => r.email === email.toLowerCase(),
    );
    return Promise.resolve(row ?? null);
  }
  findById(id: string): Promise<IUserRecord | null> {
    return Promise.resolve(this.rows.get(id) ?? null);
  }
  existsByEmail(email: string): Promise<boolean> {
    return this.findByEmail(email).then(Boolean);
  }
  markEmailVerified(id: string): Promise<void> {
    this.rows.get(id)!.isEmailVerified = true;
    return Promise.resolve();
  }
  setRefreshTokenHash(id: string, hash: string | null): Promise<void> {
    this.rows.get(id)!.refreshTokenHash = hash;
    return Promise.resolve();
  }
  setPasswordResetToken(
    id: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<void> {
    const row = this.rows.get(id)!;
    row.passwordResetTokenHash = tokenHash;
    row.passwordResetExpiresAt = expiresAt;
    return Promise.resolve();
  }
  consumePasswordResetToken(
    tokenHash: string,
    passwordHash: string,
    now: Date,
  ): Promise<string | null> {
    const row = [...this.rows.values()].find(
      (r) =>
        r.passwordResetTokenHash === tokenHash &&
        r.passwordResetExpiresAt !== null &&
        r.passwordResetExpiresAt > now,
    );
    if (!row) return Promise.resolve(null);
    Object.assign(row, {
      passwordHash,
      passwordResetTokenHash: null,
      passwordResetExpiresAt: null,
      refreshTokenHash: null,
      isEmailVerified: true,
    });
    return Promise.resolve(row.id);
  }
}

interface SentReset {
  to: string;
  url: string;
  minutes: number;
}

class FakeMail {
  readonly resets: SentReset[] = [];
  sendPasswordReset(to: string, url: string, minutes: number): Promise<void> {
    this.resets.push({ to, url, minutes });
    return Promise.resolve();
  }
}

function makeService(users: FakeUsers, mail: FakeMail): AuthService {
  const config = new ConfigService({
    OTP_EXPIRY_MINUTES: '10',
    JWT_ACCESS_SECRET: 'access-secret',
    JWT_REFRESH_SECRET: 'refresh-secret',
    JWT_ACCESS_EXPIRY_SECONDS: '900',
    JWT_REFRESH_EXPIRY_SECONDS: '604800',
    APP_BASE_URL: 'https://app.example.com/',
  });
  return new AuthService(
    users,
    {} as IOtpRepository,
    new JwtService(),
    mail as unknown as MailService,
    config,
  );
}

/** Lets the un-awaited mail promise settle. */
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

function tokenFrom(url: string): string {
  return new URL(url).searchParams.get('token')!;
}

async function refusal(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (err) {
    return err as Error;
  }
  throw new Error('expected the call to be refused');
}

const NEW_PASSWORD = 'N3w-P@ssw0rd';

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('AuthService password reset', () => {
  let users: FakeUsers;
  let mail: FakeMail;
  let service: AuthService;

  beforeEach(() => {
    users = new FakeUsers();
    mail = new FakeMail();
    service = makeService(users, mail);
  });

  describe('forgotPassword', () => {
    it('does nothing for an unknown email, without failing', async () => {
      await expect(
        service.forgotPassword('nobody@example.com'),
      ).resolves.toBeUndefined();
      await flush();

      expect(mail.resets).toHaveLength(0);
    });

    it('stores only the token hash and emails a link holding the plain token', async () => {
      const user = users.add('jane@example.com');

      await service.forgotPassword('jane@example.com');
      await flush();

      expect(mail.resets).toHaveLength(1);
      const sent = mail.resets[0];
      expect(sent.to).toBe('jane@example.com');
      expect(sent.minutes).toBe(PASSWORD_RESET_TTL_MINUTES);
      expect(
        sent.url.startsWith('https://app.example.com/reset-password?token='),
      ).toBe(true);

      const token = tokenFrom(sent.url);
      expect(token.length).toBeGreaterThanOrEqual(43);
      expect(user.passwordResetTokenHash).toBe(hashResetToken(token));
      expect(user.passwordResetTokenHash).not.toContain(token);

      const ttlMs = user.passwordResetExpiresAt!.getTime() - Date.now();
      expect(ttlMs).toBeGreaterThan((PASSWORD_RESET_TTL_MINUTES - 1) * 60_000);
      expect(ttlMs).toBeLessThanOrEqual(PASSWORD_RESET_TTL_MINUTES * 60_000);
    });

    it('does not fail the request when the email cannot be sent', async () => {
      users.add('jane@example.com');
      mail.sendPasswordReset = () => Promise.reject(new Error('smtp down'));

      await expect(
        service.forgotPassword('jane@example.com'),
      ).resolves.toBeUndefined();
      await flush();
    });
  });

  describe('resetPassword', () => {
    async function requestLink(email: string): Promise<string> {
      await service.forgotPassword(email);
      await flush();
      return tokenFrom(mail.resets[mail.resets.length - 1].url);
    }

    it('sets the new password, signs out everywhere and verifies the email', async () => {
      const user = users.add('jane@example.com');
      const token = await requestLink('jane@example.com');

      await service.resetPassword(token, NEW_PASSWORD);

      expect(await bcrypt.compare(NEW_PASSWORD, user.passwordHash)).toBe(true);
      expect(user.refreshTokenHash).toBeNull();
      expect(user.isEmailVerified).toBe(true);
      expect(user.passwordResetTokenHash).toBeNull();
    });

    it('works only once', async () => {
      users.add('jane@example.com');
      const token = await requestLink('jane@example.com');
      await service.resetPassword(token, NEW_PASSWORD);

      const err = await refusal(service.resetPassword(token, 'An0ther-P@ss'));
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      expect(err.message).toBe(PASSWORD_RESET_INVALID);
    });

    it('rejects a wrong token with the same message, changing nothing', async () => {
      const user = users.add('jane@example.com');
      await requestLink('jane@example.com');

      const err = await refusal(
        service.resetPassword('x'.repeat(43), NEW_PASSWORD),
      );
      expect(err.message).toBe(PASSWORD_RESET_INVALID);
      expect(user.passwordHash).toBe('old-hash');
      expect(user.refreshTokenHash).toBe('live-refresh-hash');
    });

    it('rejects an expired token with the same message', async () => {
      const user = users.add('jane@example.com');
      const token = await requestLink('jane@example.com');
      user.passwordResetExpiresAt = new Date(Date.now() - 1000);

      const err = await refusal(service.resetPassword(token, NEW_PASSWORD));
      expect(err.message).toBe(PASSWORD_RESET_INVALID);
      expect(user.passwordHash).toBe('old-hash');
    });

    it('keeps only the newest link working', async () => {
      users.add('jane@example.com');
      const first = await requestLink('jane@example.com');
      const second = await requestLink('jane@example.com');

      const err = await refusal(service.resetPassword(first, NEW_PASSWORD));
      expect(err.message).toBe(PASSWORD_RESET_INVALID);
      await expect(
        service.resetPassword(second, NEW_PASSWORD),
      ).resolves.toBeUndefined();
    });
  });
});
