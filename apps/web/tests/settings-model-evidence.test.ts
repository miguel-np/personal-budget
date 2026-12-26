import { describe, expect, it } from 'vitest';
import { hasModelObservation, settingsModelEvidence } from '../src/settings-model-evidence.js';

describe('settings model evidence', () => {
  it('distinguishes local detection from a verified remote response', () => {
    const advanced = { streaming: 'unknown', structuredOutput: 'unknown', toolCalling: 'unknown' };
    const capabilities = { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false };
    const capabilitySupport = { streaming: 'unverified', structuredOutput: 'unverified', toolCalling: 'unverified' };
    const models = (observation: string) => [
      { id: 'checked', status: 'available', capabilities, capabilitySupport, evidence: { schemaVersion: 1, observation, advanced } },
      { id: 'pending', status: 'configured' },
    ];
    expect(settingsModelEvidence('ollama', { configured: true, status: 'available', models: models('local-model-detected') })).toEqual([
      { name: 'checked', evidence: 'Detectado por Ollama' },
      { name: 'pending', evidence: 'Configurado, sin verificar' },
    ]);
    expect(settingsModelEvidence('openai', { configured: true, status: 'configured', models: models('accepted-text-response') })[0]?.evidence)
      .toBe('Respondió con texto en esta instancia');
    expect(settingsModelEvidence('compatible', { configured: true, status: 'configured', models: models('accepted-provider-response') })[0]?.evidence)
      .toBe('Se recibió una respuesta del proveedor en esta instancia');
  });

  it('never promotes an old, unknown-version or inconsistent evidence contract to a verified response or declaration', () => {
    const advanced = { streaming: 'operator-declared', structuredOutput: 'unknown', toolCalling: 'operator-declared' };
    const capabilities = { textGeneration: true, streaming: true, structuredOutput: false, toolCalling: true };
    const capabilitySupport = { streaming: 'supported', structuredOutput: 'unverified', toolCalling: 'supported' };
    const base = { status: 'available', capabilities, capabilitySupport };
    const models = [
      { ...base, id: 'legacy' },
      { ...base, id: 'future', evidence: { schemaVersion: 2, observation: 'accepted-provider-response', advanced } },
      { ...base, id: 'wrong-source', evidence: { schemaVersion: 1, observation: 'accepted-text-response', advanced } },
      { ...base, id: 'unknown-field', evidence: { schemaVersion: 1, observation: 'accepted-provider-response', advanced: { ...advanced, toolCalling: 'verified' } } },
      { ...base, id: 'declared-and-observed', evidence: { schemaVersion: 1, observation: 'accepted-provider-response', advanced } },
    ];
    const result = settingsModelEvidence('compatible', { status: 'available', configured: true, models });
    expect(result.slice(0, 4)).toEqual([
      { name: 'legacy', evidence: 'Sin verificar' },
      { name: 'future', evidence: 'Sin verificar' },
      { name: 'wrong-source', evidence: 'Sin verificar' },
      { name: 'unknown-field', evidence: 'Sin verificar' },
    ]);
    expect(result[4]).toMatchObject({
      name: 'declared-and-observed', evidence: 'Se recibió una respuesta del proveedor en esta instancia',
      declaredCapabilities: ['streaming', 'toolCalling'],
    });
    expect(settingsModelEvidence('compatible', { status: 'available', configured: false, models })[4]?.evidence)
      .toBe('Conexión sin configurar');
  });

  it('does not use declared capabilities or an aggregate status as evidence for one model', () => {
    const models = [
      { id: 'declared', status: 'configured', capabilitySupport: { toolCalling: 'supported' } },
      { id: 'unknown', status: 'other' },
    ];
    expect(settingsModelEvidence('compatible', { status: 'available', models }).map(({ evidence }) => evidence))
      .toEqual(['Configurado, sin verificar', 'Sin verificar']);
    expect(settingsModelEvidence('openai', { status: 'not_configured', models: [{ id: 'checked', status: 'available' }] })[0]?.evidence)
      .toBe('Conexión sin configurar');
  });

  it('handles absent, duplicate and unavailable status conservatively', () => {
    expect(settingsModelEvidence('ollama', {})).toEqual([]);
    const models = [
      { id: 'missing', status: 'model_missing' },
      { id: 'offline', status: 'unavailable' },
      { id: 'duplicate', status: 'available' },
      { id: 'duplicate', status: 'available' },
      null, { id: ' ' },
    ];
    expect(settingsModelEvidence('ollama', { status: 'model_missing', models }).map(({ evidence }) => evidence))
      .toEqual(['No detectado por Ollama', 'No disponible', 'Sin verificar']);
  });
});

describe('provider provenance fails closed on malformed v1 payloads', () => {
  const capabilities = { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false };
  const capabilitySupport = { streaming: 'unverified', structuredOutput: 'unverified', toolCalling: 'unverified' };
  const advanced = { streaming: 'unknown', structuredOutput: 'unknown', toolCalling: 'unknown' };
  const model = { id: 'checked', status: 'available', capabilities, capabilitySupport,
    evidence: { schemaVersion: 1, observation: 'accepted-text-response', advanced } };

  it.each([undefined, null, 'true', 1, false])('does not treat configured=%s as evidence', configured => {
    const provider = { configured, status: 'available', models: [model] };
    expect(hasModelObservation('openai', provider)).toBe(false);
    expect(settingsModelEvidence('openai', provider)[0]?.evidence).not.toContain('Respondió');
  });

  it.each([
    { capabilities: undefined }, { capabilities: null },
    { capabilities: { ...capabilities, textGeneration: false } },
    { capabilities: { ...capabilities, streaming: 'false' } },
    { capabilitySupport: null },
    { capabilitySupport: { streaming: 'unknown', structuredOutput: 'unverified', toolCalling: 'unverified' } },
  ])('does not treat contradictory or malformed model metadata as evidence: %j', patch => {
    const provider = { configured: true, status: 'available', models: [{ ...model, ...patch }] };
    expect(hasModelObservation('openai', provider)).toBe(false);
    expect(settingsModelEvidence('openai', provider)[0]?.evidence).toBe('Sin verificar');
  });

  it('does not require text generation for an accepted tool-only compatible response', () => {
    const provider = { configured: true, status: 'available', models: [{ ...model,
      capabilities: { ...capabilities, textGeneration: false, toolCalling: true },
      capabilitySupport: { ...capabilitySupport, toolCalling: 'supported' },
      evidence: { schemaVersion: 1, observation: 'accepted-provider-response', advanced: { ...advanced, toolCalling: 'operator-declared' } },
    }] };
    expect(hasModelObservation('compatible', provider)).toBe(true);
    expect(settingsModelEvidence('compatible', provider)[0]?.declaredCapabilities).toEqual(['toolCalling']);
  });
});
