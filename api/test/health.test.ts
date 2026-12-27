import { Router } from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';

const webhooks = { secret: 'test', handleDelivery: () => Promise.resolve('') };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /api/health', () => {
  it('returns 200 when the database is reachable', async () => {
    const app = createApp({ checkDatabase: () => Promise.resolve(), webhooks, dashboard: Router() });

    const response = await request(app).get('/api/health');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('returns 503 and logs the reason when the database is not reachable', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const reason = new Error('connection refused');
    const app = createApp({ checkDatabase: () => Promise.reject(reason), webhooks, dashboard: Router() });

    const response = await request(app).get('/api/health');

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      status: 'error',
      message: 'The database is not reachable.',
    });
    expect(log).toHaveBeenCalledWith('Health check failed:', reason);
  });
});
