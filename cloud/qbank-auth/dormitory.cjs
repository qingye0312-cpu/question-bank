'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { cloneDefaultState } = require('./dormitory-defaults.cjs');

const FORMAT = 'qbank-dormitory-state-1';
const MAX_TEXT = 500;

function json(statusCode, value, cache = 'no-store') {
  return {
    statusCode,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': cache,
      'x-content-type-options': 'nosniff',
    },
    body: JSON.stringify(value),
  };
}

function text(statusCode, body, contentType = 'text/plain; charset=utf-8') {
  return {
    statusCode,
    headers: {
      'content-type': contentType,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'",
    },
    body,
  };
}

function integer(value) {
  return Number.isSafeInteger(value);
}

function boundedText(value, max = MAX_TEXT) {
  return typeof value === 'string' && value.length <= max;
}

function validateState(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('state must be an object');
  if (!integer(input.rotation)) throw new Error('rotation must be an integer');
  if (!Array.isArray(input.roster) || input.roster.length < 1 || input.roster.length > 100) throw new Error('roster is invalid');
  if (!Array.isArray(input.tasks) || input.tasks.length < 1 || input.tasks.length > 100) throw new Error('tasks are invalid');

  const serials = new Set();
  const roster = input.roster.map((item, index) => {
    if (!item || typeof item !== 'object' || !integer(item.serial) || item.serial < 1 || serials.has(item.serial)) throw new Error(`roster row ${index + 1} is invalid`);
    if (!boundedText(item.side, 40) || !integer(item.bed) || item.bed < 1 || !boundedText(item.name, 80) || !item.name.trim()) throw new Error(`roster row ${index + 1} is invalid`);
    if (!boundedText(item.area, 120) || !boundedText(item.note, MAX_TEXT)) throw new Error(`roster row ${index + 1} is invalid`);
    serials.add(item.serial);
    return { serial: item.serial, side: item.side.trim(), bed: item.bed, name: item.name.trim(), area: item.area.trim(), note: item.note.trim() };
  });

  const ids = new Set();
  const tasks = input.tasks.map((item, index) => {
    if (!item || typeof item !== 'object' || !integer(item.id) || item.id < 1 || ids.has(item.id)) throw new Error(`task row ${index + 1} is invalid`);
    if (!boundedText(item.area, 120) || !item.area.trim() || !boundedText(item.description, MAX_TEXT)) throw new Error(`task row ${index + 1} is invalid`);
    ids.add(item.id);
    return { id: item.id, area: item.area.trim(), description: item.description.trim() };
  });

  return { format: FORMAT, rotation: input.rotation, roster, tasks };
}

function readState(stateFile) {
  try {
    const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    const clean = validateState(saved);
    return {
      ...clean,
      revision: integer(saved.revision) && saved.revision >= 0 ? saved.revision : 0,
      updated_at: typeof saved.updated_at === 'string' ? saved.updated_at : null,
    };
  } catch (error) {
    if (error && error.code === 'ENOENT') return { ...cloneDefaultState(), revision: 0, updated_at: null };
    throw new Error('宿舍轮班保存文件损坏');
  }
}

function writeState(stateFile, state) {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  const temporary = `${stateFile}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, stateFile);
}

function createDormitoryHandler({ siteRoot, stateFile }) {
  const indexPath = path.join(siteRoot, 'index.html');
  return async function dormitory(event) {
    const requestPath = event.path || '';
    if (requestPath !== '/dormitory' && requestPath !== '/dormitory/' && !requestPath.startsWith('/dormitory/')) return null;

    if (requestPath === '/dormitory' || requestPath === '/dormitory/') {
      try { return text(200, fs.readFileSync(indexPath), 'text/html; charset=utf-8'); }
      catch { return text(503, '宿舍轮班页面暂不可用'); }
    }

    if (requestPath === '/dormitory/api/state') {
      if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: { 'cache-control': 'no-store', 'access-control-allow-methods': 'GET, PUT, OPTIONS', 'access-control-allow-headers': 'content-type' }, body: '' };
      if (event.httpMethod === 'GET') {
        try { return json(200, readState(stateFile)); }
        catch (error) { return json(500, { error: { code: 'STATE_READ_FAILED', message: error.message } }); }
      }
      if (event.httpMethod === 'PUT') {
        let input;
        try { input = JSON.parse(event.body || ''); }
        catch { return json(400, { error: { code: 'JSON_INVALID', message: '保存内容不是合法 JSON' } }); }
        const expectedRevision = input?.expected_revision;
        if (!integer(expectedRevision) || expectedRevision < 0) return json(400, { error: { code: 'REVISION_INVALID', message: '保存版本号无效' } });
        let current;
        try { current = readState(stateFile); }
        catch (error) { return json(500, { error: { code: 'STATE_READ_FAILED', message: error.message } }); }
        if (expectedRevision !== current.revision) return json(409, { error: { code: 'STATE_CONFLICT', message: '服务器上的轮班数据已经更新，请重新加载', current } });
        let clean;
        try { clean = validateState(input); }
        catch (error) { return json(422, { error: { code: 'STATE_INVALID', message: error.message } }); }
        const saved = { ...clean, revision: current.revision + 1, updated_at: new Date().toISOString() };
        try { writeState(stateFile, saved); return json(200, saved); }
        catch { return json(500, { error: { code: 'STATE_WRITE_FAILED', message: '保存轮班数据失败' } }); }
      }
      return json(405, { error: { code: 'METHOD_NOT_ALLOWED', message: '不支持的保存请求' } });
    }

    return json(404, { error: { code: 'NOT_FOUND', message: '宿舍轮班资源不存在' } });
  };
}

module.exports = { createDormitoryHandler, validateState };
