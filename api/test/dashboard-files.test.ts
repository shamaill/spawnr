import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Router } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'spawnr-'));
  await writeFile(join(folder, 'index.html'), '<title>Spawnr</title>');
});

afterEach(async () => {
  await rm(folder, { recursive: true });
});

function createTestApp(dashboardFolder?: string) {
  return createApp({
    checkDatabase: () => Promise.resolve(),
    webhooks: { secret: 'test', handleDelivery: () => Promise.resolve('') },
    dashboard: Router(),
    dashboardFolder,
  });
}

it('serves the dashboard on the server, but never inside another page', async () => {
  const response = await request(createTestApp(folder)).get('/');

  expect(response.text).toContain('Spawnr');
  expect(response.get('Content-Security-Policy')).toBe("frame-ancestors 'none'");
  expect((await request(createTestApp(folder)).get('/missing')).status).toBe(404);
});

it('leaves the dashboard to Vite on a developer computer', async () => {
  expect((await request(createTestApp()).get('/')).status).toBe(404);
});
