import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const options = { skip: process.platform === 'win32' };
function setup(t, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pb-setup-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, '.nvm'));
  writeFileSync(join(root, '.nvm', 'nvm.sh'), [
    'nvm() {',
    '  case "$1" in',
    '    install) printf "instalado" > .fixture-node ;;',
    '    use) test -f .fixture-node ;;',
    '    *) return 99 ;;',
    '  esac',
    '}',
  ].join('\n') + '\n');
  copyFileSync(new URL('./setup-local.sh', import.meta.url), join(root, 'scripts', 'setup-local.sh'));
  writeFileSync(join(root, '.nvmrc'), '26.15.0\n');
  writeFileSync(join(root, 'package.json'), '{}\n');
  writeFileSync(join(root, 'package-lock.json'), '{}\n');
  writeFileSync(join(root, '.env.example'), 'AI_ENABLED=false\n');
  const tools = {
    docker: `case "$1" in
      compose) [ "$2" = version ] ;;
      context) printf '%s\\n' "${'$'}{DOCKER_ENDPOINT:-unix:///var/run/docker.sock}" ;;
      info) [ "${'$'}{DOCKER_UNAVAILABLE:-0}" = 0 ] ;;
      *) exit 99 ;;
    esac`,
    node: `case "$1" in
      --version) if [ "$BOOTSTRAP_RUNTIME" = 1 ] && [ ! -f .fixture-node ]; then echo v24.0.0; else echo v26.15.0; fi ;;
      -p) echo 12.2.3 ;;
      *) exit 99 ;;
    esac`,
    npm: `case "$1" in
      --version) if [ "$BOOTSTRAP_RUNTIME" = 1 ] && [ ! -f .fixture-npm ]; then echo 11.0.0; else echo 12.2.3; fi ;;
      install) test "$*" = "install --global npm@12.2.3" && printf 'instalado' > .fixture-npm ;;
      ci) [ "${'$'}{NPM_CI_FAILS:-0}" = 0 ] ;;
      *) exit 99 ;;
    esac`,
  };
  for (const [command, body] of Object.entries(tools)) {
    writeFileSync(join(bin, command), '#!/bin/sh\n' + body + '\n', { mode: 0o700 });
  }
  const run = () => spawnSync('bash', ['scripts/setup-local.sh'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PATH: bin + ':/usr/bin:/bin', HOME: root, NVM_DIR: join(root, '.nvm'), DOCKER_CONTEXT: '', DOCKER_HOST: '', ...overrides },
  });
  return { root, run, envFile: join(root, '.env') };
}

test('setup prepares private configuration, and retry never overwrites it', options, (t) => {
  const { root, run, envFile } = setup(t);
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Preparación completada/);
  assert.equal(readFileSync(envFile, 'utf8'), 'AI_ENABLED=false\n');
  assert.equal(statSync(envFile).mode & 0o777, 0o600);
  assert.equal(existsSync(join(root, '.local')), false);
  writeFileSync(envFile, 'ACTUAL_SERVER_PASSWORD=valor-ficticio\n');
  const second = run();
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /conservado tu archivo/);
  assert.doesNotMatch(second.stdout + second.stderr, /valor-ficticio/);
  assert.equal(readFileSync(envFile, 'utf8'), 'ACTUAL_SERVER_PASSWORD=valor-ficticio\n');
});

test('setup stops with a clear recovery hint when local Docker is unavailable', options, (t) => {
  const { run, envFile } = setup(t, { DOCKER_UNAVAILABLE: '1' });
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Abre Docker Desktop/);
  assert.doesNotMatch(result.stdout, /\[2\/4\]/);
  assert.equal(existsSync(envFile), false);
});

test('setup refuses a non-local Docker endpoint before installing anything', options, (t) => {
  const { run, envFile } = setup(t, { DOCKER_HOST: 'tcp://127.0.0.1:2375' });
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /destino no local/);
  assert.doesNotMatch(result.stdout, /\[2\/4\]/);
  assert.equal(existsSync(envFile), false);
});

test('setup can be retried if the dependency installation fails', options, (t) => {
  const { run, envFile } = setup(t, { NPM_CI_FAILS: '1' });
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No se completó npm ci/);
  assert.doesNotMatch(result.stdout, /Preparación completada/);
  assert.equal(existsSync(envFile), false);
});

test('setup uses nvm when Node and npm do not match the repository pins', options, (t) => {
  const { root, run, envFile } = setup(t, { BOOTSTRAP_RUNTIME: '1' });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Node\.js 26\.15\.0 y npm 12\.2\.3 listos/);
  assert.equal(existsSync(join(root, '.fixture-node')), true);
  assert.equal(existsSync(join(root, '.fixture-npm')), true);
  assert.equal(existsSync(envFile), true);
});
