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

test('the web detail has no copy action and intake reuses desktop validation', () => {
  const app = read('web/src/App.tsx');
  assert.doesNotMatch(app, /复制题目与答案|copyQuestion/);
  const intake = read('web/src/IntakeDialog.tsx');
  assert.match(intake, /parseModelReply/);
  assert.match(intake, /MODEL_PROMPT/);
  assert.match(intake, /复制提示词/);
  const upload = read('web/src/intake-upload.ts');
  assert.match(upload, /qbank-confirmed-upload-1/);
  assert.match(upload, /qbank-upload-1/);
  assert.match(upload, /validateStandardQuestion/);
});

test('the web stylesheet keeps a single-column mobile layout with safe areas and 16px controls', () => {
  const css = read('web/src/styles.css');
  assert.match(css, /@media \(max-width: 900px\)/);
  assert.match(css, /\.has-detail \.detail-pane/);
  assert.match(css, /safe-area-inset-top/);
  assert.match(css, /safe-area-inset-bottom/);
  assert.match(css, /font-size: 16px/);
  assert.match(css, /@media \(max-width: 340px\)/);
});
