import type { IUserRecord, UserRole } from '../interfaces/user.interface';

// ─── Injection Token ──────────────────────────────────────────────────────────
// Used with @Inject() so the service depends on the abstraction, not the
// concrete Mongoose implementation. Swap the binding in auth.module.ts to
// change the persistence layer without touching any other file.

export const USER_REPOSITORY = Symbol('IUserRepository');

// ─── Input Types ─────────────────────────────────────────────────────────────

export interface CreateUserData {
  email: string;
  passwordHash: string;
  role?: UserRole;
}

// ─── Repository Interface ─────────────────────────────────────────────────────
// Defines the contract the service layer relies on. The concrete implementation
// lives in infrastructure/repository/ and is opaque to everything above it.

export interface IUserRepository {
  create(data: CreateUserData): Promise<IUserRecord>;
  findByEmail(email: string): Promise<IUserRecord | null>;
  findById(id: string): Promise<IUserRecord | null>;
  existsByEmail(email: string): Promise<boolean>;
  markEmailVerified(id: string): Promise<void>;
  setRefreshTokenHash(id: string, hash: string | null): Promise<void>;

  // ── Password reset ──
  /** Stores the hash of a new reset token, replacing any pending one. */
  setPasswordResetToken(
    id: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<void>;
  /**
   * Atomically uses a reset token: if a user holds `tokenHash` and it has not
   * expired at `now`, sets the new password hash, clears the token (single
   * use), revokes the refresh token and marks the email verified, all in one
   * write. Returns that user's id, or null when the token matched nothing.
   */
  consumePasswordResetToken(
    tokenHash: string,
    passwordHash: string,
    now: Date,
  ): Promise<string | null>;
}
