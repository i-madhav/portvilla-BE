import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  ProfileOwnerGuard,
  type ProfileRequest,
} from '../profile/guards/profile-owner.guard';

import { SessionService } from './session.service';
import { CreateSessionDto, SessionResponseDto } from './dto/create-session.dto';
import type { SessionActivityDto } from './dto/session-activity.dto';
import {
  CreateSessionEndpoint,
  SessionWebhookEndpoint,
  SessionActivityEndpoint,
} from './swagger/session.swagger';

export const SESSION_CREATE_LIMIT = 5;
export const SESSION_CREATE_TTL_MS = 60_000;

@ApiTags('Session')
@Controller('session')
export class SessionController {
  constructor(private readonly sessionService: SessionService) {}

  // Every call mints a LiveKit room and dispatches a paid agent, so it is
  // limited far below the global 100/min: 5 per minute per IP.
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Throttle({
    default: { limit: SESSION_CREATE_LIMIT, ttl: SESSION_CREATE_TTL_MS },
  })
  @CreateSessionEndpoint()
  createSession(@Body() dto: CreateSessionDto): Promise<SessionResponseDto> {
    return this.sessionService.createSession(dto);
  }

  /**
   * LiveKit lifecycle webhook. Public — authenticity comes from the signed body,
   * verified in the service, not from a bearer token. Reads the raw body so the
   * signature matches the exact bytes LiveKit signed.
   */
  // LiveKit can legitimately burst lifecycle events; authenticity is enforced by
  // signature verification, so the generic IP rate limit does not apply here.
  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  @SkipThrottle()
  @SessionWebhookEndpoint()
  async handleWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('authorization') authHeader?: string,
  ): Promise<{ received: true }> {
    const raw = req.rawBody?.toString('utf8') ?? '';
    await this.sessionService.handleWebhook(raw, authHeader);
    return { received: true };
  }

  @Get('activity')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, ProfileOwnerGuard)
  @SessionActivityEndpoint()
  getActivity(@Req() req: ProfileRequest): Promise<SessionActivityDto> {
    return this.sessionService.getActivity(req.profile.id);
  }
}
