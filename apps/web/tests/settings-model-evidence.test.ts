import { describe, expect, it } from 'vitest';
import { settingsModelEvidence } from '../src/settings-model-evidence.js';

describe('settings model evidence', () => {
  it('distinguishes local detection from a verified remote response', () => {
    const models = [{ id: 'checked', status: 'available' }, { id: 'pending', status: 'configured' }];
    expect(settingsModelEvidence('ollama', { status: 'available', models })).toEqual([
      { name: 'checked', evidence: 'Detectado por Ollama' },
      { name: 'pending', evidence: 'Configurado, sin verificar' },
    ]);
    expect(settingsModelEvidence('openai', { status: 'configured', models })[0]?.evidence)
      .toBe('Respondió con texto en esta instancia');
    expect(settingsModelEvidence('compatible', { status: 'configured', models })[0]?.evidence)
      .toBe('Se recibió una respuesta del proveedor en esta instancia');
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
