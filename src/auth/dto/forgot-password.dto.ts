import { ApiProperty } from '@nestjs/swagger';
import { IsEmail } from 'class-validator';

export class ForgotPasswordDto {
  @ApiProperty({
    example: 'user@example.com',
    description:
      'The account email. The response is the same whether or not it is registered.',
  })
  @IsEmail({}, { message: 'Please provide a valid email address.' })
  email!: string;
}
