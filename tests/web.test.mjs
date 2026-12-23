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
test('web intake requires an audit link and blocks near-identical questions before the batch', () => {
  const intake = read('web/src/IntakeDialog.tsx');
  const prompt = read('templates/大模型拍照识题_单题输出提示词_v1_草案.txt');
  assert.match(intake, /findSimilarQuestion/);
  assert.match(intake, /已阻止进入待上传/);
  assert.match(intake, /清除内容/);
  assert.match(intake, /source_url/);
  assert.match(prompt, /source_url/);
  assert.match(prompt, /审核网页链接/);
  assert.match(prompt, /直接拒绝进入待上传/);
});

test('the web stylesheet keeps a single-column mobile layout with safe areas and 16px controls', () => {
  const css = read('web/src/styles.css');
  assert.match(css, /@media \(max-width: 900px\)/);
  assert.match(css, /\.has-detail \.detail-pane/);
  assert.match(css, /safe-area-inset-top/);
  assert.match(css, /safe-area-inset-bottom/);
  assert.match(css, /font-size: 16px/);
  assert.match(css, /@media \(max-width: 380px\)/);
});

test('permission and account sheets exit from the left and the desktop admin list is stacked', () => {
  const account = read('web/src/AccountPanel.tsx');
  const admin = read('web/src/AdminPanel.tsx');
  const css = read('web/src/styles.css');
  assert.match(account, /sheet-exit/);
  assert.match(account, /退出账号与权限/);
  assert.match(admin, /sheet-exit/);
  assert.match(admin, /退出权限管理/);
  assert.doesNotMatch(account, /关闭账号面板/);
  assert.doesNotMatch(admin, /关闭权限管理/);
  assert.doesNotMatch(css, /grid-template-columns: 1\.05fr 1fr/);
  assert.match(css, /\.admin-columns \{[\s\S]*?flex-direction: column/);
  assert.match(css, /@keyframes dialog-in/);
  assert.match(css, /@keyframes detail-in/);
  assert.match(css, /prefers-reduced-motion: reduce/);
});

test('web upload uses an exclusive progress page and a cross-tab lock', () => {
  const intake = read('web/src/IntakeDialog.tsx');
  const app = read('web/src/App.tsx');
  const service = read('cloud/qbank-auth/service.cjs');
  assert.match(intake, /upload-page/);
  assert.match(intake, /独占上传/);
  assert.match(intake, /intake-batch/);
  assert.match(intake, /全部上传/);
  assert.match(intake, /buildConfirmedUploadBatch/);
  assert.match(intake, /qbank-upload-v1/);
  assert.match(intake, /beforeunload/);
  assert.match(intake, /uploading\.current/);
  assert.match(intake, /重试上传/);
  assert.match(intake, /上传完成/);
  assert.match(app, /uploadExclusive/);
  assert.match(service, /serialUpload/);
  assert.match(service, /uploadQueues/);
});

test('every dialog, drawer and detail pane has a delayed exit animation', () => {
  const app = read('web/src/App.tsx');
  const css = read('web/src/styles.css');
  assert.match(app, /closeDialog/);
  assert.match(app, /dialogClosing/);
  assert.match(app, /detailClosing/);
  assert.match(css, /@keyframes overlay-out/);
  assert.match(css, /@keyframes dialog-out/);
  assert.match(css, /@keyframes drawer-out/);
  assert.match(css, /@keyframes detail-out/);
  assert.match(css, /\.overlay\.is-closing/);
  assert.match(css, /\.upload-page\.is-closing/);
  assert.match(css, /\.has-detail \.detail-pane\.is-closing/);
});

test('the export button is permission-gated and opens the full browser export flow', () => {
  const app = read('web/src/App.tsx');
  const dialog = read('web/src/ExportDialog.tsx');
  const css = read('web/src/styles.css');
  assert.match(app, /hasWordExportPermission/);
  assert.match(app, /canExport && <button type="button" className="topbar-export"/);
  assert.match(app, /<ExportDialog/);
  assert.match(dialog, /DateTimePicker/);
  assert.match(dialog, /按录入时间/);
  assert.match(dialog, /按修订版本/);
  assert.match(dialog, /buildPackage/);
  assert.match(dialog, /buildDocx/);
  assert.match(dialog, /buildXlsx/);
  assert.match(dialog, /buildJsonl/);
  assert.match(dialog, /buildJson/);
  assert.match(dialog, /导出全量 JSON/);
  assert.match(dialog, /导出待审核 JSON/);
  assert.match(css, /\.topbar-export/);
  assert.match(css, /\.export-sheet/);
  assert.match(css, /aspect-ratio: 16 \/ 9/);
});

test('web questions use the proof-of-work gate, encrypted transport and protected cache', () => {
  const bank = read('web/src/bank.ts');
  const gate = read('web/src/web-gate.ts');
  const app = read('web/src/App.tsx');
  const css = read('web/src/styles.css');
  assert.match(bank, /fetchEncryptedQuestionFile/);
  assert.match(bank, /qbank-web-v2/);
  assert.match(bank, /AES-GCM/);
  assert.match(bank, /ciphertext/);
  assert.match(gate, /\/v1\/web\/challenge/);
  assert.match(gate, /\/v1\/web\/grant/);
  assert.match(gate, /\/v1\/web\/banks\//);
  assert.match(gate, /x-qbank-read-token/);
  assert.match(gate, /crypto\.subtle\.decrypt/);
  assert.match(app, /question-watermark/);
  assert.match(app, /禁止复制或批量抓取/);
  assert.match(css, /\.question-watermark/);
  assert.match(css, /user-select: none/);
});

test('the result list loads the next batch automatically near the bottom', () => {
  const app = read('web/src/App.tsx');
  const css = read('web/src/styles.css');
  assert.match(app, /new IntersectionObserver/);
  assert.match(app, /load-more-sentinel/);
  assert.match(app, /rootMargin: '0px 0px 600px 0px'/);
  assert.match(app, /Math\.min\(results\.length, value \+ 96\)/);
  assert.match(css, /\.load-more-sentinel/);
  assert.doesNotMatch(app, /className="load-more"/);
});

test('the question body is painted on canvas instead of exposing text nodes', () => {
  const app = read('web/src/App.tsx');
  const canvas = read('web/src/CanvasText.tsx');
  assert.match(app, /CanvasText/);
  assert.match(app, /canvas-stem/);
  assert.match(app, /canvas-option/);
  assert.match(app, /canvas-answer/);
  assert.match(app, /canvas-explanation/);
  assert.match(app, /row-snippet-canvas/);
  assert.match(app, /row-answer-canvas/);
  assert.match(app, /maxLines=\{3\} lazy/);
  assert.match(canvas, /getContext\('2d'\)/);
  assert.match(canvas, /fillText/);
  assert.match(canvas, /NO_LINE_START/);
  assert.match(canvas, /IntersectionObserver/);
  assert.match(canvas, /rootMargin: '300px 0px'/);
  assert.match(canvas, /TOP_PADDING/);
  assert.match(canvas, /BOTTOM_PADDING/);
  assert.match(canvas, /aria-label=\{ariaLabel\}/);
});

test('keyboard Tab traversal is disabled on the web reader', () => {
  const app = read('web/src/App.tsx');
  assert.match(app, /if \(event\.key === 'Tab'\)/);
  assert.match(app, /event\.preventDefault\(\)/);
});

test('URLs inside multi-line source blocks stay clickable', () => {
  const app = read('web/src/App.tsx');
  const css = read('web/src/styles.css');
  assert.match(app, /function sourceNodes/);
  assert.match(app, /target="_blank" rel="noreferrer noopener"/);
  assert.match(app, /presentation\.sources\.map\(\(source, index\) => <p key=\{index\}>\{sourceNodes\(source\)\}<\/p>\)/);
  assert.match(app, /className="canvas-explanation" ariaLabel="答案解析" linkify/);
  assert.match(css, /\.canvas-text-wrap > a/);
});

test('answer conflicts are listed on the upload failure page with a delete action', () => {
  const dialog = read('web/src/IntakeDialog.tsx');
  const api = read('web/src/api.ts');
  const css = read('web/src/styles.css');
  assert.match(api, /readonly details: unknown/);
  assert.match(dialog, /UploadConflict/);
  assert.match(dialog, /api\?\.code === 'ANSWER_CONFLICT'/);
  assert.match(dialog, /删除这 \{conflicts\.length\} 道冲突题/);
  assert.match(dialog, /本批答案：\{item\.uploaded_answer\} · 正式答案：\{item\.formal_answer\}/);
  assert.match(css, /\.upload-conflicts/);
});

test('pending answer review and upload result are wired into the web', () => {
  const app = read('web/src/App.tsx');
  const dialog = read('web/src/IntakeDialog.tsx');
  const pending = read('web/src/PendingAnswersDialog.tsx');
  assert.match(app, /topbar-pending/);
  assert.match(app, /PendingAnswersDialog/);
  assert.match(dialog, /去审核/);
  assert.match(dialog, /pending_count/);
  assert.match(pending, /pending-answers/);
  assert.match(pending, /采用上传答案/);
  assert.match(pending, /保留正式答案/);
});

test('answer conflicts are queued for review instead of blocking the upload', () => {
  const dialog = read('web/src/IntakeDialog.tsx');
  const pending = read('web/src/PendingAnswersDialog.tsx');
  const app = read('web/src/App.tsx');
  assert.match(dialog, /pending_count/);
  assert.match(dialog, /进入待审核/);
  assert.match(dialog, /去审核/);
  assert.match(pending, /pending-answers/);
  assert.match(pending, /采用上传答案/);
  assert.match(pending, /保留正式答案/);
  assert.match(app, /topbar-pending/);
});

test('OrangePi also exposes a direct LAN/Tailscale download portal and same-origin HTTPS entry', () => {
  const caddy = read('tools/self-host/orangepi/Caddyfile');
  assert.match(caddy, /\(qbank-desktop-downloads\)\s*\{/);
  assert.equal((caddy.match(/handle \/download\*/g) || []).length, 1);
  assert.match(caddy, /import qbank-desktop-downloads/);
  assert.equal((caddy.match(/import qbank-routes/g) || []).length, 2);
  assert.match(caddy, /https:\/\/qbank\.acharrystar\.top:8013 \{\s*bind 192\.168\.0\.160 192\.168\.0\.220 100\.77\.5\.123/);
  assert.match(caddy, /http:\/\/192\.168\.0\.160:8014, http:\/\/192\.168\.0\.220:8014, http:\/\/100\.77\.5\.123:8014 \{\s*bind 192\.168\.0\.160 192\.168\.0\.220 100\.77\.5\.123\s*import qbank-desktop-downloads[\s\S]*?redir \* \/download 302/);
});
