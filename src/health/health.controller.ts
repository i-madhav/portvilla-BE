import { Controller, Get, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';

import { HealthService, type HealthReport } from './health.service';
import { HealthEndpoint } from './swagger/health.swagger';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  // Probes and monitors poll this, so the per-IP limit does not apply.
  @Get()
  @SkipThrottle()
  @HealthEndpoint()
  async check(
    @Res({ passthrough: true }) res: Response,
  ): Promise<HealthReport> {
    const report = await this.healthService.check();
    res.status(report.status === 'ok' ? 200 : 503);
    return report;
  }
}
