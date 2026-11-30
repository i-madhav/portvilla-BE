import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes, randomInt } from 'crypto';

import { MailService } from '../mail/mail.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { LoginWithOtpDto } from './dto/login-otp.dto';
import { JwtPayload, JwtTokenPair } from './interfaces/jwt.interface';
import { IUserRecord } from './interfaces/user.interface';
import { OtpPurpose } from './interfaces/otp.interface';
import { USER_REPOSITORY } from './domain/user-repository.interface';
import type { IUserRepository } from './domain/user-repository.interface';
import { OTP_REPOSITORY } from './domain/otp-repository.interface';
import type { IOtpRepository } from './domain/otp-repository.interface';

const BCRYPT_ROUNDS = 12;

/** A reset link works once and for this long. */
export const PASSWORD_RESET_TTL_MINUTES = 30;
/** Where reset links point when APP_BASE_URL is unset: the production frontend. */
export const DEFAULT_APP_BASE_URL = 'https://portvilla.vercel.app';
export const PASSWORD_RESET_INVALID =
  'This reset link is invalid or has expired.';

/** SHA-256 hex of a reset token. A random 256-bit token needs no slow hash. */
export function hashResetToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly otpExpiryMinutes: number;
  private readonly jwtAccessSecret: string;
  private readonly jwtRefreshSecret: string;
  /** Expiry in seconds — passed directly to jsonwebtoken as a number. */
  private readonly jwtAccessExpirySeconds: number;
  private readonly jwtRefreshExpirySeconds: number;
  /** Frontend origin that reset links point at, without a trailing slash. */
  private readonly appBaseUrl: string;

  constructor(
    @Inject(USER_REPOSITORY) private readonly userRepository: IUserRepository,
    @Inject(OTP_REPOSITORY) private readonly otpRepository: IOtpRepository,
    private readonly jwtService: JwtService,
    private readonly mailService: MailService,
    // configService is consumed only during construction; not stored as a field.
    configService: ConfigService,
  ) {
    this.otpExpiryMinutes = Number(
      configService.getOrThrow<string>('OTP_EXPIRY_MINUTES'),
    );
    this.jwtAccessSecret = configService.getOrThrow('JWT_ACCESS_SECRET');
    this.jwtRefreshSecret = configService.getOrThrow('JWT_REFRESH_SECRET');
    this.jwtAccessExpirySeconds = Number(
      configService.getOrThrow('JWT_ACCESS_EXPIRY_SECONDS'),
    );
    this.jwtRefreshExpirySeconds = Number(
      configService.getOrThrow('JWT_REFRESH_EXPIRY_SECONDS'),
    );
    this.appBaseUrl = (
      configService.get<string>('APP_BASE_URL') ?? DEFAULT_APP_BASE_URL
    ).replace(/\/+$/, '');
  }

  // ─── Registration ─────────────────────────────────────────────────────────

  /**
   * Creates a new user account and dispatches an email-verification OTP.
   * Throws ConflictException if the email is already registered.
   */
  async register(dto: RegisterDto): Promise<void> {
    this.logger.debug(`register: checking if email exists (${dto.email})`);
    const exists = await this.userRepository.existsByEmail(dto.email);
    if (exists) {
      this.logger.warn(`register: email already registered (${dto.email})`);
      throw new ConflictException('An account with this email already exists.');
    }

    this.logger.debug(
      `register: hashing password and creating user (${dto.email})`,
    );
    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
    await this.userRepository.create({ email: dto.email, passwordHash });

    await this.issueAndSendOtp(dto.email, OtpPurpose.EMAIL_VERIFICATION);
    this.logger.log(
      `register: account created, verification OTP dispatched (${dto.email})`,
    );
  }

  // ─── Email Verification ───────────────────────────────────────────────────

  /**
   * Validates the OTP and marks the user's email as verified.
   */
  async verifyEmail(dto: VerifyOtpDto): Promise<void> {
    this.logger.debug(`verifyEmail: start (${dto.email})`);
    const user = await this.requireUser(dto.email);

    await this.validateOtp(dto.email, dto.otp, OtpPurpose.EMAIL_VERIFICATION);

    await this.userRepository.markEmailVerified(user.id);
    await this.otpRepository.deleteByEmailAndPurpose(
      dto.email,
      OtpPurpose.EMAIL_VERIFICATION,
    );
    this.logger.log(`verifyEmail: email verified (${dto.email})`);
  }

  /**
   * Issues a fresh email-verification OTP.
   * Throws ConflictException if the email is already verified.
   */
  async resendVerificationOtp(email: string): Promise<void> {
    this.logger.debug(`resendVerificationOtp: start (${email})`);
    const user = await this.requireUser(email);

    if (user.isEmailVerified) {
      this.logger.warn(
        `resendVerificationOtp: email already verified (${email})`,
      );
      throw new ConflictException('This email address is already verified.');
    }

    await this.issueAndSendOtp(email, OtpPurpose.EMAIL_VERIFICATION);
    this.logger.log(
      `resendVerificationOtp: verification OTP re-sent (${email})`,
    );
  }

  // ─── Password-based Login ─────────────────────────────────────────────────

  /**
   * Authenticates a user with email + password.
   * Returns a JWT access/refresh token pair on success.
   */
  async login(dto: LoginDto): Promise<JwtTokenPair> {
    this.logger.debug(`login: start (${dto.email})`);
    const user = await this.requireUser(dto.email);
    await this.requireEmailVerified(user);

    this.logger.debug(`login: comparing password (${dto.email})`);
    const passwordMatch = await bcrypt.compare(dto.password, user.passwordHash);
    if (!passwordMatch) {
      this.logger.warn(`login: invalid password (${dto.email})`);
      throw new UnauthorizedException('Invalid email or password.');
    }

    const tokens = await this.issueTokenPair(user);
    this.logger.log(`login: success (userId=${user.id})`);
    return tokens;
  }

  // ─── Passwordless OTP Login ───────────────────────────────────────────────

  /**
   * Step 1: Sends a one-time login OTP to the registered email.
   */
  async requestLoginOtp(email: string): Promise<void> {
    this.logger.debug(`requestLoginOtp: start (${email})`);
    const user = await this.requireUser(email);
    await this.requireEmailVerified(user);

    await this.issueAndSendOtp(email, OtpPurpose.LOGIN);
    this.logger.log(`requestLoginOtp: login OTP sent (${email})`);
  }

  /**
   * Step 2: Validates the login OTP and returns a JWT token pair.
   */
  async loginWithOtp(dto: LoginWithOtpDto): Promise<JwtTokenPair> {
    this.logger.debug(`loginWithOtp: start (${dto.email})`);
    const user = await this.requireUser(dto.email);
    await this.requireEmailVerified(user);

    await this.validateOtp(dto.email, dto.otp, OtpPurpose.LOGIN);

    await this.otpRepository.deleteByEmailAndPurpose(
      dto.email,
      OtpPurpose.LOGIN,
    );

    const tokens = await this.issueTokenPair(user);
    this.logger.log(`loginWithOtp: success (userId=${user.id})`);
    return tokens;
  }

  // ─── Token Refresh ────────────────────────────────────────────────────────

  /**
   * Validates the refresh token and rotates the token pair.
   * Throws UnauthorizedException if the token is invalid, expired, or revoked.
   */
  async refreshTokens(refreshToken: string): Promise<JwtTokenPair> {
    this.logger.debug('refreshTokens: verifying refresh token signature');
    let payload: JwtPayload;

    try {
      payload = this.jwtService.verify<JwtPayload>(refreshToken, {
        secret: this.jwtRefreshSecret,
      });
    } catch {
      this.logger.warn('refreshTokens: refresh token invalid or expired');
      throw new UnauthorizedException('Refresh token is invalid or expired.');
    }

    const user = await this.userRepository.findById(payload.sub);
    if (!user || !user.refreshTokenHash) {
      this.logger.warn(
        `refreshTokens: session revoked, no stored token (userId=${payload.sub})`,
      );
      throw new UnauthorizedException(
        'Session has been revoked. Please log in again.',
      );
    }

    const tokenMatch = await bcrypt.compare(
      refreshToken,
      user.refreshTokenHash,
    );
    if (!tokenMatch) {
      // Possible token reuse — revoke session immediately.
      this.logger.warn(
        `refreshTokens: token reuse detected, revoking session (userId=${user.id})`,
      );
      await this.userRepository.setRefreshTokenHash(user.id, null);
      throw new UnauthorizedException(
        'Refresh token has already been used. Please log in again.',
      );
    }

    const tokens = await this.issueTokenPair(user);
    this.logger.log(`refreshTokens: token pair rotated (userId=${user.id})`);
    return tokens;
  }

  // ─── Logout ───────────────────────────────────────────────────────────────

  /**
   * Revokes the stored refresh token for the given user id.
   */
  async logout(userId: string): Promise<void> {
    this.logger.debug(`logout: revoking refresh token (userId=${userId})`);
    await this.userRepository.setRefreshTokenHash(userId, null);
    this.logger.log(`logout: session revoked (userId=${userId})`);
  }

  // ─── Password reset ───────────────────────────────────────────────────────

  /**
   * Emails a single-use reset link if the email belongs to an account.
   *
   * Returns the same way for an unknown email, and does not wait for the SMTP
   * send, so neither the response nor its timing says whether the email is
   * registered. A send failure is logged (recipient only, never the token).
   */
  async forgotPassword(email: string): Promise<void> {
    const user = await this.userRepository.findByEmail(email);
    if (!user) {
      this.logger.log(`forgotPassword: no account, nothing sent (${email})`);
      return;
    }

    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(
      Date.now() + PASSWORD_RESET_TTL_MINUTES * 60 * 1000,
    );
    await this.userRepository.setPasswordResetToken(
      user.id,
      hashResetToken(token),
      expiresAt,
    );

    const resetUrl = `${this.appBaseUrl}/reset-password?token=${token}`;
    void this.mailService
      .sendPasswordReset(user.email, resetUrl, PASSWORD_RESET_TTL_MINUTES)
      .then(() =>
        this.logger.log(`forgotPassword: reset link sent (userId=${user.id})`),
      )
      .catch(() =>
        this.logger.error(
          `forgotPassword: reset email failed (userId=${user.id})`,
        ),
      );
  }

  /**
   * Sets a new password from a reset link. The token is single use; the reset
   * signs the user out everywhere and marks the email verified.
   */
  async resetPassword(token: string, password: string): Promise<void> {
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const userId = await this.userRepository.consumePasswordResetToken(
      hashResetToken(token),
      passwordHash,
      new Date(),
    );
    if (!userId) {
      this.logger.warn('resetPassword: token invalid, used or expired');
      throw new UnprocessableEntityException(PASSWORD_RESET_INVALID);
    }
    this.logger.log(
      `resetPassword: password changed, sessions revoked (userId=${userId})`,
    );
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  private async requireUser(email: string): Promise<IUserRecord> {
    const user = await this.userRepository.findByEmail(email);
    if (!user) {
      this.logger.warn(`requireUser: no account found (${email})`);
      throw new NotFoundException('No account found for this email address.');
    }
    return user;
  }

  private async requireEmailVerified(user: IUserRecord): Promise<void> {
    if (!user.isEmailVerified) {
      this.logger.warn(
        `requireEmailVerified: email not verified (${user.email})`,
      );
      throw new ForbiddenException(
        'Email address is not verified. Please verify your email first.',
      );
    }
  }

  /**
   * Generates a plain OTP, hashes and persists it, then emails it to the user.
   */
  private async issueAndSendOtp(
    email: string,
    purpose: OtpPurpose,
  ): Promise<void> {
    const otp = this.generateOtp();
    const otpHash = await bcrypt.hash(otp, BCRYPT_ROUNDS);
    const expiresAt = new Date(Date.now() + this.otpExpiryMinutes * 60 * 1000);

    // Note: the plain OTP is intentionally never logged — only the fact one was issued.
    this.logger.debug(
      `issueAndSendOtp: persisting ${purpose} OTP, expires ${expiresAt.toISOString()} (${email})`,
    );
    await this.otpRepository.upsert({ email, otpHash, purpose, expiresAt });
    await this.mailService.sendOtp(email, otp, this.otpExpiryMinutes);
    this.logger.debug(`issueAndSendOtp: ${purpose} OTP emailed (${email})`);
  }

  /**
   * Verifies a plain OTP against the stored hash and checks expiry.
   * Throws UnprocessableEntityException on mismatch or expiry.
   */
  private async validateOtp(
    email: string,
    otp: string,
    purpose: OtpPurpose,
  ): Promise<void> {
    this.logger.debug(
      `validateOtp: looking up latest ${purpose} OTP (${email})`,
    );
    const record = await this.otpRepository.findLatest(email, purpose);

    if (!record || record.expiresAt < new Date()) {
      this.logger.warn(
        `validateOtp: ${purpose} OTP missing or expired (${email})`,
      );
      throw new UnprocessableEntityException(
        'OTP has expired. Please request a new one.',
      );
    }

    const isValid = await bcrypt.compare(otp, record.otpHash);
    if (!isValid) {
      this.logger.warn(`validateOtp: ${purpose} OTP mismatch (${email})`);
      throw new UnprocessableEntityException(
        'Invalid OTP. Please check the code and try again.',
      );
    }
    this.logger.debug(`validateOtp: ${purpose} OTP valid (${email})`);
  }

  /**
   * Signs and returns a fresh access/refresh token pair.
   * The refresh token hash is persisted for later validation.
   */
  private async issueTokenPair(user: IUserRecord): Promise<JwtTokenPair> {
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      role: user.role,
    };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(payload, {
        secret: this.jwtAccessSecret,
        expiresIn: this.jwtAccessExpirySeconds,
      }),
      this.jwtService.signAsync(payload, {
        secret: this.jwtRefreshSecret,
        expiresIn: this.jwtRefreshExpirySeconds,
      }),
    ]);

    const refreshTokenHash = await bcrypt.hash(refreshToken, BCRYPT_ROUNDS);
    await this.userRepository.setRefreshTokenHash(user.id, refreshTokenHash);
    this.logger.debug(
      `issueTokenPair: signed and stored token pair (userId=${user.id})`,
    );

    return { accessToken, refreshToken };
  }

  /** Generates a cryptographically random 6-digit OTP string. */
  private generateOtp(): string {
    return String(randomInt(100_000, 1_000_000)).padStart(6, '0');
  }
}
