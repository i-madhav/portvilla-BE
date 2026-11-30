import { ApiProperty } from '@nestjs/swagger';
import { IsEmail } from 'class-validator';

import {
  ACCOUNT_PASSWORD_DESCRIPTION,
  IsAccountPassword,
} from './account-password.decorator';

export class RegisterDto {
  @ApiProperty({
    example: 'user@example.com',
    description: 'The email address for the new account.',
  })
  @IsEmail({}, { message: 'Please provide a valid email address.' })
  email: string;

  @ApiProperty({
    example: 'P@ssw0rd!',
    description: ACCOUNT_PASSWORD_DESCRIPTION,
    minLength: 8,
    maxLength: 64,
  })
  @IsAccountPassword()
  password: string;
}
