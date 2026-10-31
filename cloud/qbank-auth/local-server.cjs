'use strict';

// The self-hosted HTTP service for the desktop app and Mini Program.
// It deliberately has no framework or third-party runtime dependency.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createHandler } = require('./service.cjs');
const { createFileStore } = require('./fs-store.cjs');
const { LIMITS } = require('./common.cjs');
const { parseDelta, validateStandardQuestion, parseModelReply } = require('./intake.cjs');

function loadEnvFile(file) {
  if (!file) return {};
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index < 1) continue;
    const key = trimmed.slice(0, index).trim();
    let value = trimmed.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
      value = value.slice(1, -1);
    values[key] = value;
  }
  return values;
}

function bodyOf(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > Math.ceil(LIMITS.requestBytes * 1.34)) { reject(new Error('request too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function resolveDormitoryFiles(settings) {
  const packagedRoot = path.join(__dirname, 'dormitory');
  if (fs.existsSync(path.join(packagedRoot, 'dormitory.cjs'))) {
    return { handlerPath: path.join(packagedRoot, 'dormitory.cjs'), siteRoot: path.join(packagedRoot, 'web') };
  }
  const projectRoot = path.resolve(settings.QBANK_DORMITORY_PROJECT || path.join(__dirname, '../../../宿舍轮班'));
  return { handlerPath: path.join(projectRoot, 'src/dormitory.cjs'), siteRoot: path.join(projectRoot, 'web') };
}

function createLocalServer({ env = process.env } = {}) {
  const fileEnv = loadEnvFile(env.QBANK_ENV_FILE);
  const settings = { ...fileEnv, ...env };
  const store = createFileStore({ root: settings.QBANK_STORAGE_ROOT || '/var/lib/qbank-auth' });
  const handler = createHandler({
    env: () => settings,
    store,
    parseDelta,
    validateStandardQuestion,
    parseModelReply,
  });
  const dormitoryFiles = resolveDormitoryFiles(settings);
  const { createDormitoryHandler } = require(dormitoryFiles.handlerPath);
  const dormitory = createDormitoryHandler({
    siteRoot: dormitoryFiles.siteRoot,
    stateFile: settings.QBANK_DORMITORY_STATE_FILE || path.join(settings.QBANK_STORAGE_ROOT || '/var/lib/qbank-auth', 'dormitory-state.json'),
  });
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const body = req.method === 'GET' || req.method === 'HEAD' ? '' : await bodyOf(req);
      const event = { httpMethod: req.method, path: url.pathname, headers: req.headers, body };
      const response = await dormitory(event) || await handler(event);
      res.statusCode = response.statusCode;
      for (const [key, value] of Object.entries(response.headers || {})) res.setHeader(key, value);
      res.end(response.body || '');
    } catch {
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: '服务暂不可用，请保留本地数据后重试' } }));
    }
  });
  return { server, store, settings };
}

if (require.main === module) {
  const { server, settings, store } = createLocalServer();
  const host = settings.QBANK_BIND_HOST || '127.0.0.1';
  const port = Number(settings.QBANK_PORT || 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('QBANK_PORT 无效');
  server.listen(port, host, () => console.log(`qbank-auth listening on ${host}:${port}; storage=${store.root}`));
  const stop = signal => server.close(() => { console.log(`qbank-auth stopped (${signal})`); process.exit(0); });
  process.once('SIGTERM', () => stop('SIGTERM')); process.once('SIGINT', () => stop('SIGINT'));
}

module.exports = { createLocalServer, loadEnvFile };
