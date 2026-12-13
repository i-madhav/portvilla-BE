/**
 * Sentry error tracking. Imported first in `main.ts`, before anything else
 * loads, so the SDK can wrap the modules it instruments.
 *
 * It runs before `ConfigModule`, so it reads the same env files itself: in
 * production `SENTRY_DSN` lives in the mounted secret, not in process.env.
 * Without a DSN this is a no-op. Errors only: no tracing. `dataCollection` is
 * turned off field by field because the SDK's defaults collect request headers,
 * cookies, bodies, user info, LLM prompts and stack-frame variables, any of
 * which can carry tokens, passwords or profile text.
 * See docs/decisions/2026-12-01-health-and-error-tracking.md.
 */
import { config } from 'dotenv';
import * as Sentry from '@sentry/nestjs';

import { ENV_FILE_PATHS } from './shared/configuration/env-files.config';

config({ path: ENV_FILE_PATHS, quiet: true });

const dsn = process.env.SENTRY_DSN;
if (dsn) {
  Sentry.init({
    dsn,
    environment:
      process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV ?? 'development',
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    },
    tracesSampleRate: 0,
  });
}
