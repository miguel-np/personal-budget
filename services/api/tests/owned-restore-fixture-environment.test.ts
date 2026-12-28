import { parseEnv } from 'node:util';
import { expect, test } from 'vitest';
import { restoreAcceptanceEnvironment } from '../../../scripts/owned-restore-fixture-environment.js';

const syntheticPassword = 'ci-only-password-for-synthetic-acceptance';
const token = 'a'.repeat(64);
const source = '# Existing private fixture\nACTUAL_SERVER_URL=http://127.0.0.1:5006\nAPP_ACCESS_TOKEN=\nACTUAL_SERVER_PASSWORD=\nOTHER="value preserved"\n';

test('binds only the two exact blank fixture placeholders before the file-bound probe', () => {
  const configured = restoreAcceptanceEnvironment(source, token, syntheticPassword);
  expect(parseEnv(configured)).toEqual({ ...parseEnv(source), APP_ACCESS_TOKEN: token, ACTUAL_SERVER_PASSWORD: syntheticPassword });
  expect(configured).toBe(source.replace('APP_ACCESS_TOKEN=\n', 'APP_ACCESS_TOKEN='+token+'\n').replace('ACTUAL_SERVER_PASSWORD=\n', 'ACTUAL_SERVER_PASSWORD='+syntheticPassword+'\n'));
  expect(parseEnv(source).ACTUAL_SERVER_PASSWORD).toBe('');
});

test('rejects missing, duplicate, nonblank or environment-mismatched credential without echoing any value', () => {
  const malformed = [
    source.replace('ACTUAL_SERVER_PASSWORD=\n',''),
    source+'ACTUAL_SERVER_PASSWORD=\n',
    source+'export ACTUAL_SERVER_PASSWORD =\n',
    source.replace('ACTUAL_SERVER_PASSWORD=\n','ACTUAL_SERVER_PASSWORD=other\n'),
    source.replace('APP_ACCESS_TOKEN=\n','APP_ACCESS_TOKEN=other\n'),
    source+'APP_ACCESS_TOKEN=\n',
    source+'export APP_ACCESS_TOKEN =\n',
  ];
  for (const candidate of malformed) expect(() => restoreAcceptanceEnvironment(candidate, token, syntheticPassword)).toThrow('Synthetic restore fixture configuration is invalid.');
  for (const password of [undefined, '', 'not-approved']) expect(() => restoreAcceptanceEnvironment(source, token, password)).toThrow('Synthetic restore fixture configuration is invalid.');
  expect(() => restoreAcceptanceEnvironment(source, 'malformed', syntheticPassword)).toThrow('Synthetic restore fixture configuration is invalid.');
});
