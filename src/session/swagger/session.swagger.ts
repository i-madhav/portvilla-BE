import { applyDecorators, HttpStatus } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';

import {
  CreateSessionDto,
  SessionResponseDto,
} from '../dto/create-session.dto';
import { SessionActivityDto } from '../dto/session-activity.dto';

// ─── POST /session ────────────────────────────────────────────────────────────

export const CreateSessionEndpoint = (): MethodDecorator =>
  applyDecorators(
    ApiOperation({
      summary: 'Create a LiveKit voice session',
      description:
        'Provisions a unique LiveKit room, mints a participant access token with the correct ' +
        'agent dispatch baked into `RoomConfiguration`, persists the session record, and ' +
        'returns everything the frontend needs to call `session.start()`.\n\n' +
        '**GUEST** — generates a random room name and identity; dispatches `welcome-agent`.\n\n' +
        '**USER** — looks up the profile by `profileUsername`; dispatches `portvilla-portfolio` ' +
        'with `{ profile_id, profile_username }` in the LiveKit job metadata so the agent can ' +
        'fetch portfolio context on startup.',
    }),
    ApiBody({ type: CreateSessionDto }),
    ApiResponse({
      status: HttpStatus.CREATED,
      description:
        'Session created. Hand `participantToken` and `livekitUrl` to the LiveKit SDK.',
      type: SessionResponseDto,
    }),
    ApiResponse({
      status: HttpStatus.BAD_REQUEST,
      description:
        'Validation error — e.g. `profileUsername` is missing or malformed for a USER session.',
    }),
    ApiResponse({
      status: HttpStatus.NOT_FOUND,
      description:
        'No servable profile for `profileUsername`: unknown, private, or password-protected ' +
        '(only public profiles have an agent). All three return the same body.',
    }),
    ApiResponse({
      status: HttpStatus.TOO_MANY_REQUESTS,
      description:
        'The per-IP rate limit on this route (5 per minute, no `code`), or a spend limit, told ' +
        'apart by `code`:\n\n' +
        '- `MINUTE_BUDGET_EXHAUSTED` (+ `resetsAt`): this profile has used its ' +
        '`MONTHLY_MINUTES_PER_PROFILE` of ended conversation for the current UTC month.\n' +
        '- `AGENT_BUSY` (+ `retryAfterSec`): the profile is under budget, but its open ' +
        'conversations, each reserving `SESSION_MAX_MINUTES`, would take it over. Clears as ' +
        'they end.\n' +
        '- `DAILY_CAPACITY_REACHED` (+ `resetsAt`): the platform has spent ' +
        '`PLATFORM_DAILY_MINUTES` today (UTC). Applies to guest sessions too.',
    }),
    ApiResponse({
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      description:
        'LiveKit token generation failed — check LIVEKIT_API_KEY / LIVEKIT_API_SECRET.',
    }),
  );

// ─── POST /session/webhook ────────────────────────────────────────────────────

export const SessionWebhookEndpoint = (): MethodDecorator =>
  applyDecorators(
    ApiOperation({
      summary: 'LiveKit lifecycle webhook',
      description:
        'Public endpoint called by LiveKit. Authenticity is verified from the signed request ' +
        'body, not a bearer token. `participant_joined` (the minted visitor) transitions a ' +
        'session PENDING → ACTIVE; `room_finished` transitions it to ENDED and records endedAt. ' +
        'Unknown events and rooms are acknowledged with 200 so LiveKit does not retry.',
    }),
    ApiResponse({ status: HttpStatus.OK, description: 'Event acknowledged.' }),
    ApiResponse({
      status: HttpStatus.UNAUTHORIZED,
      description: 'Webhook signature verification failed.',
    }),
  );

// ─── GET /session/activity ────────────────────────────────────────────────────

export const SessionActivityEndpoint = (): MethodDecorator =>
  applyDecorators(
    ApiBearerAuth(),
    ApiOperation({
      summary: 'Agent conversation activity',
      description:
        "The authenticated owner's agent-conversation activity. Counts only sessions that " +
        'reached ACTIVE/ENDED — never PENDING mints — so figures reflect real conversations. ' +
        'Activity is measured from the webhook deploy date onward; older sessions stay PENDING ' +
        'and are excluded.',
    }),
    ApiResponse({
      status: HttpStatus.OK,
      description: 'Activity summary.',
      type: SessionActivityDto,
    }),
    ApiResponse({
      status: HttpStatus.UNAUTHORIZED,
      description: 'Missing or invalid access token.',
    }),
    ApiResponse({
      status: HttpStatus.NOT_FOUND,
      description: 'No profile for this account.',
    }),
  );
