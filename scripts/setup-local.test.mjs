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
  writeFileSync(join(root, '.nvmrc'), '26.15.1\n');
  writeFileSync(join(root, 'package.json'), '{}\n');
  writeFileSync(join(root, 'package-lock.json'), '{}\n');
  writeFileSync(join(root, '.env.example'), 'AI_ENABLED=false\n');
  const tools = {
    docker: `if [ "$1" = --context ] && [ "$2" = default ]; then shift 2; fi
    case "$1" in
      compose) [ "$2" = version ] ;;
      context) case "$2" in show) echo default ;; inspect) echo "\${FIXTURE_ENDPOINT:-unix:///var/run/docker.sock}" ;; *) exit 99 ;; esac ;;
      info) [ "\${FIXTURE_UNAVAILABLE:-0}" = 0 ] ;;
      *) exit 99 ;;
    esac`,
    node: `case "$1" in
      --version) if [ "$BOOTSTRAP_RUNTIME" = 1 ] && [ ! -f .fixture-node ]; then echo v24.0.0; else echo v26.15.1; fi ;;
      -p) echo 12.2.3 ;;
      --import)
        case "$*" in
          "--import tsx scripts/setup-hardened-actual.ts") ;;
          "--import tsx scripts/setup-hardened-actual.ts --prepare-fresh-initialization") touch .fresh-mode ;;
          *) exit 99 ;;
        esac
        if [ -f .env ]; then echo "Se ha conservado tu configuración endurecida existente."; else
          mkdir -p .local/hardened
          touch .local/hardened/.prepared-runtime.json
          (umask 077; cat .env.example > .env)
        fi ;;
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
  const run = (args = []) => spawnSync('bash', ['scripts/setup-local.sh', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(DOCKER_|COMPOSE_)/u.test(name))), PATH: bin + ':/usr/bin:/bin', HOME: root, NVM_DIR: join(root, '.nvm'), ...overrides },
  });
  return { root, run, envFile: join(root, '.env') };
}

test('setup delegates to approved preparation, and retry preserves configuration', options, (t) => {
  const { root, run, envFile } = setup(t);
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Preparación completada/);
  assert.equal(readFileSync(envFile, 'utf8'), 'AI_ENABLED=false\n');
  assert.equal(statSync(envFile).mode & 0o777, 0o600);
  assert.equal(existsSync(join(root, '.local/hardened/.prepared-runtime.json')), true);
  writeFileSync(envFile, 'ACTUAL_SERVER_PASSWORD=valor-ficticio\n');
  const second = run();
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /conservado tu configuración/);
  assert.doesNotMatch(second.stdout + second.stderr, /valor-ficticio/);
  assert.equal(readFileSync(envFile, 'utf8'), 'ACTUAL_SERVER_PASSWORD=valor-ficticio\n');
});

test('setup stops with a clear recovery hint when local Docker is unavailable', options, (t) => {
  const { run, envFile } = setup(t, { FIXTURE_UNAVAILABLE: '1' });
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Abre Docker Desktop/);
  assert.doesNotMatch(result.stdout, /\[2\/4\]/);
  assert.equal(existsSync(envFile), false);
});

test('setup refuses a non-local Docker endpoint before installing anything', options, (t) => {
  const { run, envFile } = setup(t, { FIXTURE_ENDPOINT: 'tcp://127.0.0.1:2375' });
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /motor local aprobado/);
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
  assert.match(result.stdout, /Node\.js 26\.15\.1 y npm 12\.2\.3 listos/);
  assert.equal(existsSync(join(root, '.fixture-node')), true);
  assert.equal(existsSync(join(root, '.fixture-npm')), true);
  assert.equal(existsSync(envFile), true);
});

test('setup preserves prior configuration and refuses runtime overrides', options, (t) => {
  const prior = setup(t);
  writeFileSync(prior.envFile, 'ACTUAL_IMAGE=legacy-fixture\n');
  const blocked = prior.run();
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /instalación anterior/);
  assert.equal(readFileSync(prior.envFile, 'utf8'), 'ACTUAL_IMAGE=legacy-fixture\n');
  assert.doesNotMatch(blocked.stdout, /\[1\/4\]/);
  const remote = setup(t, { DOCKER_HOST: 'tcp://127.0.0.1:2375' });
  assert.equal(remote.run().status, 1);
  assert.equal(existsSync(remote.envFile), false);
});

test('explicit first-install preparation forwards the exact flag and next command', options, (t) => {
  const { root, run } = setup(t);
  const result = run(['--new-first-install']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(root, '.fresh-mode')), true);
  assert.match(result.stdout, /npm run actual:start -- --initialize-fresh/);
});

test('unknown setup flags refuse before installing', options, (t) => {
  const { run, envFile } = setup(t);
  const result = run(['--unexpected']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Opción no válida/);
  assert.equal(existsSync(envFile), false);
});
