import { describe, expect, it } from 'vitest';
import { nodeRuntimeFailure } from '../src/node-runtime.js';

describe('runtime de la API local', () => {
  it('acepta la versión fijada y parches estables de la misma serie', () => {
    expect(nodeRuntimeFailure('v26.15.1', '26.15.1\r\n')).toBeUndefined();
    expect(nodeRuntimeFailure('26.15.2', '26.15.1')).toBeUndefined();
    expect(nodeRuntimeFailure('26.16.0', '26.15.1')).toBeUndefined();
    expect(nodeRuntimeFailure(process.versions.node)).toBeUndefined();
  });

  it.each(['26.15.0', '26.14.99', '24.22.3', '27.0.0', '26.15.1-rc.0', 'no-es-una-versión'])(
    'rechaza %s e indica cómo activar el mínimo fijado',
    version => {
      expect(nodeRuntimeFailure(version, '26.15.1')).toMatch(/Node.js 26\.15\.1.*nvm install y nvm use/u);
    },
  );

  it('no muestra el contenido de una configuración de versión inválida', () => {
    const unexpected = 'contenido no válido';
    expect(nodeRuntimeFailure('26.15.1', unexpected)).toContain('revisa .nvmrc');
    expect(nodeRuntimeFailure('26.15.1', unexpected)).not.toContain(unexpected);
  });
});
