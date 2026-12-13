import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ConnectionStates, type Connection } from 'mongoose';

/** How long the database may take to answer before the check calls it down. */
export const MONGO_PING_TIMEOUT_MS = 2_000;

export interface HealthReport {
  status: 'ok' | 'error';
  mongo: 'up' | 'down';
}

/**
 * One question: can this instance reach its database right now. Used by the
 * Cloud Run startup probe and, later, an uptime monitor. It reveals nothing
 * else (no versions, no hostnames).
 */
@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(@InjectConnection() private readonly connection: Connection) {}

  async check(): Promise<HealthReport> {
    const up = await this.pingMongo();
    return up
      ? { status: 'ok', mongo: 'up' }
      : { status: 'error', mongo: 'down' };
  }

  private async pingMongo(): Promise<boolean> {
    const db = this.connection.db;
    if (this.connection.readyState !== ConnectionStates.connected || !db) {
      this.logger.warn(
        `health: mongo not connected (readyState=${this.connection.readyState})`,
      );
      return false;
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`no answer in ${MONGO_PING_TIMEOUT_MS} ms`)),
          MONGO_PING_TIMEOUT_MS,
        );
      });
      await Promise.race([db.admin().ping(), timeout]);
      return true;
    } catch (err) {
      this.logger.warn(`health: mongo ping failed (${(err as Error).message})`);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}
