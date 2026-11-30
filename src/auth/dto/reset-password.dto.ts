import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';

import {
  ACCOUNT_PASSWORD_DESCRIPTION,
  IsAccountPassword,
} from './account-password.decorator';

export class ResetPasswordDto {
  @ApiProperty({
    description: 'The `token` query parameter from the emailed reset link.',
    example: 'q3Yk0f2v8m1T9xR4wZ6bN5cH7jL0pS2dA8eG1uI3oK4',
  })
  @IsString()
  // 32 random bytes in base64url is 43 characters; the bounds only reject junk.
  @Length(20, 200, { message: 'This reset link is invalid or has expired.' })
  token!: string;

  @ApiProperty({
    example: 'N3w-P@ssw0rd',
    description: ACCOUNT_PASSWORD_DESCRIPTION,
    minLength: 8,
    maxLength: 64,
  })
  @IsAccountPassword()
  password!: string;
}
