import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const DATABASE_URL = 'postgres://user@localhost:5434/example';
const PRIVATE_KEY = '-----BEGIN RSA PRIVATE KEY-----';
const REQUIRED = {
  DATABASE_URL,
  GITHUB_WEBHOOK_SECRET: 'secret',
  GITHUB_APP_ID: '12',
  GITHUB_APP_PRIVATE_KEY_BASE64: Buffer.from(PRIVATE_KEY).toString('base64'),
  GITHUB_CLIENT_ID: 'client',
  GITHUB_CLIENT_SECRET: 'client-secret',
};

describe('loadConfig', () => {
  it('reads all values', () => {
    expect(loadConfig({ ...REQUIRED, API_PORT: '4100' })).toEqual({
      databaseUrl: DATABASE_URL,
      port: 4100,
      webhookSecret: 'secret',
      github: {
        appId: '12',
        privateKey: PRIVATE_KEY,
        clientId: 'client',
        clientSecret: 'client-secret',
      },
      dashboardUrl: 'http://spawnr.localhost:5173',
    });
  });

  it('uses port 4000 when API_PORT is empty', () => {
    expect(loadConfig({ ...REQUIRED, API_PORT: '' }).port).toBe(4000);
  });

  it('refuses a missing DATABASE_URL', () => {
    expect(() => loadConfig({})).toThrow('DATABASE_URL is missing');
  });

  it('refuses to start without the webhook secret', () => {
    expect(() => loadConfig({ DATABASE_URL })).toThrow('GITHUB_WEBHOOK_SECRET is missing');
  });

  it('does not show the value of a wrong DATABASE_URL', () => {
    const load = () => loadConfig({ DATABASE_URL: 'mysql://user:hidden@localhost/x' });
    expect(load).toThrow('must start with postgres://');
    expect(load).not.toThrow('hidden');
  });

  it.each(Object.keys(REQUIRED))('refuses to start without %s', (name) => {
    expect(() => loadConfig({ ...REQUIRED, [name]: '' })).toThrow(`${name} is missing`);
  });

  it('refuses a wrong private key without showing it', () => {
    const load = () => loadConfig({ ...REQUIRED, GITHUB_APP_PRIVATE_KEY_BASE64: 'hidden' });
    expect(load).toThrow('GITHUB_APP_PRIVATE_KEY_BASE64 is not');
    expect(load).not.toThrow('hidden');
  });

  it.each(['spawnr.localhost', 'http://x.localhost/', 'http://x/path', 'ftp://x'])(
    'refuses DASHBOARD_URL %s',
    (value) => {
      expect(() => loadConfig({ ...REQUIRED, DASHBOARD_URL: value })).toThrow('DASHBOARD_URL must');
    },
  );

  it.each(['abc', '0', '70000', '80.5'])('refuses API_PORT %s', (port) => {
    expect(() => loadConfig({ ...REQUIRED, API_PORT: port })).toThrow('API_PORT must be');
  });
});
