import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMaintenanceAdmission, registerMaintenanceAdmissionHooks } from '../../../scripts/maintenance-admission.mjs';
import { buildApp } from '../src/app.js';
import { config, createRepository } from './app-test-fixtures.js';

describe('actual API maintenance transport seams', () => {
  it('tracks actual exempt health, ready, setup and ordinary routes in the outer gate without weakening authentication', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'pb-real-api-gate-'));
    const token = 'a'.repeat(64), outer = createMaintenanceAdmission();
    const app = await buildApp({
      repository: createRepository(), config: { ...config, actualDataDir: directory, localAccessToken: token },
      logger: false,
      trustedRuntime: { installOuterAdmission: instance => registerMaintenanceAdmissionHooks(instance, outer) },
    });
    try {
      expect((await app.inject('/health')).statusCode).toBe(200);
      expect(await outer.drain(1000)).toBe(true);
      for (const url of ['/health', '/ready', '/api/v1/setup', '/api/v1/accounts']) {
        const response = await app.inject({ url, headers: { authorization: 'Bearer ' + token } });
        expect(response.statusCode).toBe(503);
        expect(response.json().error.code).toBe('MAINTENANCE_PENDING');
      }
      expect((await app.inject('/api/v1/accounts')).statusCode).toBe(401);
      const cross = await app.inject({ url: '/api/v1/accounts', headers: { origin: 'https://foreign.invalid', authorization: 'Bearer ' + token } });
      expect(cross.statusCode).toBe(403);
      expect(outer.inFlightCount).toBe(0);
    } finally { await app.close(); await rm(directory, { recursive: true, force: true }); }
  });
});
