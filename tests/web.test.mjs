import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the OrangePi Caddy route serves the web client and keeps the API on the same origin', () => {
  const caddy = read('tools/self-host/orangepi/Caddyfile');
  assert.match(caddy, /handle \/v1\/\* \{\s*reverse_proxy 127\.0\.0\.1:8080/s);
  assert.match(caddy, /handle \/health \{\s*reverse_proxy 127\.0\.0\.1:8080/s);
  assert.match(caddy, /root \* \/home\/orangepi\/qbank\/web/);
  assert.match(caddy, /try_files \{path\} \/index\.html/);
  assert.match(caddy, /Content-Security-Policy/);
  assert.match(caddy, /X-Robots-Tag "noindex, nofollow"/);
  assert.match(caddy, /@assets path \/assets\/\*/);
  assert.match(caddy, /max-age=31536000, immutable/);
});

test('the web entry is a self-hosted page without third-party scripts', () => {
  const html = read('web/index.html');
  assert.match(html, /<div id="root"><\/div>/);
  assert.match(html, /\/src\/main\.tsx/);
  assert.match(html, /noindex,nofollow/);
  assert.doesNotMatch(html, /https?:\/\/[^"']+\.(?:js|css)/i);
  const source = read('web/src/session.ts');
  assert.match(source, /client: 'web'/);
  assert.match(source, /qbank-web-refresh-v1:/);
});

test('the deploy script publishes the built files into the Caddy root', () => {
  const script = read('scripts/deploy-web.mjs');
  assert.match(script, /pnpm/);
  assert.match(script, /build:web/);
  assert.match(script, /\/home\/orangepi\/qbank\/web/);
  assert.match(script, /rsync/);
});
