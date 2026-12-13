import { ConnectionStates, type Connection } from 'mongoose';

import { HealthService, MONGO_PING_TIMEOUT_MS } from './health.service';

/** Only the fields HealthService reads. */
function aConnection(
  readyState: ConnectionStates,
  ping: () => Promise<unknown>,
): Connection {
  return {
    readyState,
    db: { admin: () => ({ ping }) },
  } as unknown as Connection;
}

describe('HealthService', () => {
  it('is ok when the database answers the ping', async () => {
    const service = new HealthService(
      aConnection(ConnectionStates.connected, () => Promise.resolve({ ok: 1 })),
    );
    await expect(service.check()).resolves.toEqual({
      status: 'ok',
      mongo: 'up',
    });
  });

  it('is down when the connection is not open, without pinging', async () => {
    const ping = jest.fn(() => Promise.resolve({ ok: 1 }));
    const service = new HealthService(
      aConnection(ConnectionStates.disconnected, ping),
    );
    await expect(service.check()).resolves.toEqual({
      status: 'error',
      mongo: 'down',
    });
    expect(ping).not.toHaveBeenCalled();
  });

  it('is down when the ping fails', async () => {
    const service = new HealthService(
      aConnection(ConnectionStates.connected, () =>
        Promise.reject(new Error('server selection timed out')),
      ),
    );
    await expect(service.check()).resolves.toEqual({
      status: 'error',
      mongo: 'down',
    });
  });

  it('is down when the ping never answers', async () => {
    jest.useFakeTimers();
    try {
      const service = new HealthService(
        aConnection(ConnectionStates.connected, () => new Promise(() => {})),
      );
      const result = service.check();
      await jest.advanceTimersByTimeAsync(MONGO_PING_TIMEOUT_MS);
      await expect(result).resolves.toEqual({ status: 'error', mongo: 'down' });
    } finally {
      jest.useRealTimers();
    }
  });
});
