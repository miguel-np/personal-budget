import { parseEnv } from 'node:util';

const unavailable = () => Error('Synthetic restore fixture configuration is invalid.');
const syntheticPassword = 'ci-only-password-for-synthetic-acceptance';
const fixtureKeys = ['APP_ACCESS_TOKEN', 'ACTUAL_SERVER_PASSWORD'] as const;

function hasExactBlankPlaceholder(source: string, key: typeof fixtureKeys[number]): boolean {
  const assignments = source.match(new RegExp('^[ \\t]*(?:export[ \\t]+)?' + key + '[ \\t]*=', 'gmu')) ?? [];
  const exact = source.match(new RegExp('^' + key + '=$', 'gmu')) ?? [];
  return assignments.length === 1 && exact.length === 1;
}

/** Pure transformation for the already-authorized published synthetic fixture.
 * Never chooses a credential for an ordinary installation. */
export function restoreAcceptanceEnvironment(source: string, token: string, password: unknown): string {
  if (password !== syntheticPassword || !/^[a-f0-9]{64}$/u.test(token) ||
      !fixtureKeys.every(key => hasExactBlankPlaceholder(source, key))) throw unavailable();
  const before = parseEnv(source);
  if (!fixtureKeys.every(key => before[key] === '')) throw unavailable();
  const configured = source.replace(/^APP_ACCESS_TOKEN=$/mu, 'APP_ACCESS_TOKEN=' + token)
    .replace(/^ACTUAL_SERVER_PASSWORD=$/mu, 'ACTUAL_SERVER_PASSWORD=' + password);
  const expected = { ...before, APP_ACCESS_TOKEN: token, ACTUAL_SERVER_PASSWORD: password };
  const after = parseEnv(configured);
  if (Object.keys(expected).length !== Object.keys(after).length ||
      Object.entries(expected).some(([key, value]) => after[key] !== value)) throw unavailable();
  return configured;
}
