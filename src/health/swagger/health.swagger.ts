import { applyDecorators, HttpStatus } from '@nestjs/common';
import { ApiOperation, ApiResponse } from '@nestjs/swagger';

export const HealthEndpoint = (): MethodDecorator =>
  applyDecorators(
    ApiOperation({
      summary: 'Health check',
      description:
        'Pings MongoDB with a 2-second timeout. Used by the Cloud Run startup probe. ' +
        'Public and not rate-limited; the body carries no versions or hostnames.',
    }),
    ApiResponse({
      status: HttpStatus.OK,
      description: 'The API can reach its database.',
      schema: { example: { status: 'ok', mongo: 'up' } },
    }),
    ApiResponse({
      status: HttpStatus.SERVICE_UNAVAILABLE,
      description: 'The database did not answer.',
      schema: { example: { status: 'error', mongo: 'down' } },
    }),
  );
