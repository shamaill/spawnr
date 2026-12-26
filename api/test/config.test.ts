import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const DATABASE_URL = 'postgres://user@localhost:5434/example';
const REQUIRED = { DATABASE_URL, GITHUB_WEBHOOK_SECRET: 'secret' };

describe('loadConfig', () => {
  it('reads all values', () => {
    expect(loadConfig({ ...REQUIRED, API_PORT: '4100' })).toEqual({
      databaseUrl: DATABASE_URL,
      port: 4100,
      webhookSecret: 'secret',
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

  it.each(['abc', '0', '70000', '80.5'])('refuses API_PORT %s', (port) => {
    expect(() => loadConfig({ ...REQUIRED, API_PORT: port })).toThrow('API_PORT must be');
  });
});
