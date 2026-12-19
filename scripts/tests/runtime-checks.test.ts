import { describe, expect, it } from 'vitest';
import { localAccessChallenge } from '@personal-budget/app-config/local-access';
import { diagnoseFrontend, parseDotEnv, safeConfigFailure, supportsNpmVersion } from '../runtime-checks.js';
describe('local runtime diagnostics', () => {
  it('parses quoted values and ignores comments', () => {
    expect(parseDotEnv('# note\nAPP_PORT=3000\nOLLAMA_MODEL=""\nACTUAL_SERVER_PASSWORD="do-not-print"\nexport AI_ENABLED=false\n')).toEqual({ APP_PORT:'3000', OLLAMA_MODEL:'', ACTUAL_SERVER_PASSWORD:'do-not-print', AI_ENABLED:'false' });
  });
  it('enforces the documented runtime baseline', () => {
    expect(supportsNpmVersion('12.2.3')).toBe(true);
    expect(supportsNpmVersion('12.2.4')).toBe(true);
    expect(supportsNpmVersion('12.2.2')).toBe(false);
    expect(supportsNpmVersion('12.1.9')).toBe(false);
    expect(supportsNpmVersion('11.21.3')).toBe(false);
    expect(supportsNpmVersion('13.0.0')).toBe(false);
  });
  it('reports variable names but never invalid values', () => {
    const message = safeConfigFailure({ issues:[{path:['ACTUAL_SERVER_PASSWORD'],message:'bad-secret-value'},{path:['APP_PORT'],message:'bad-port-value'}] });
    expect(message).toContain('ACTUAL_SERVER_PASSWORD'); expect(message).toContain('APP_PORT');
    expect(message).not.toContain('bad-secret-value'); expect(message).not.toContain('bad-port-value');
  });
  it('recognizes the frontend response with or without the configured access challenge', () => {
    const open = new Response(null, { status: 200 });
    const protectedFrontend = new Response(null, { status: 401, headers: { 'www-authenticate': localAccessChallenge } });
    expect(diagnoseFrontend(open, false)).toEqual({ severity: 'OK', detail: 'frontend local disponible' });
    expect(diagnoseFrontend(protectedFrontend, true)).toEqual({ severity: 'OK', detail: 'frontend local disponible; solicita la credencial' });
    expect(diagnoseFrontend(open, true)).toMatchObject({ severity: 'AVISO', detail: expect.stringContaining('sin pedir la credencial') });
    expect(diagnoseFrontend(protectedFrontend, false)).toMatchObject({ severity: 'AVISO', detail: expect.stringContaining('APP_ACCESS_TOKEN') });
  });
  it('does not confuse other HTTP responses with Personal Budget readiness', () => {
    const otherChallenge = new Response(null, { status: 401, headers: { 'www-authenticate': 'Basic realm="Otro servicio"' } });
    for (const response of [null, otherChallenge, new Response(null, { status: 503 })]) {
      expect(diagnoseFrontend(response, true)).toMatchObject({ severity: 'AVISO', detail: expect.stringContaining('no se pudo confirmar') });
    }
  });
  it('keeps unknown diagnostics generic', () => { expect(safeConfigFailure(new Error('password=secret'))).not.toContain('password=secret'); });
});
