import { applyDecorators } from '@nestjs/common';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

/**
 * The password rule for an account, shared by registration and password reset
 * so the two can never drift apart.
 */
export const IsAccountPassword = (): PropertyDecorator =>
  applyDecorators(
    IsString(),
    MinLength(8, { message: 'Password must be at least 8 characters.' }),
    MaxLength(64, { message: 'Password must be at most 64 characters.' }),
    Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[\W_]).+$/, {
      message:
        'Password must contain at least one uppercase letter, one lowercase letter, one digit, and one special character.',
    }),
  );

export const ACCOUNT_PASSWORD_DESCRIPTION =
  'Password must be 8–64 characters and contain at least one uppercase letter, one lowercase letter, one digit, and one special character.';
