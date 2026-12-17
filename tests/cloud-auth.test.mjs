import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID, createHash, createDecipheriv } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseDelta, validateStandardQuestion, parseModelReply, sha256 } from '../desktop/shared/intake.ts';
import { encodeUpload } from '../tools/encode-upload.mjs';

const require = createRequire(import.meta.url);
const { createHandler, LIMITS } = require('../cloud/qbank-auth/service.cjs');
const webGate = require('../cloud/qbank-auth/web-gate.cjs');
const fixture = fs.readFileSync(new URL('./fixtures/intake/mobile-delta.json', import.meta.url), 'utf8');
const packet = JSON.parse(fixture);
const bankId = packet.bank_id;
const key = 'b'.repeat(64);

function setup() {
  const states = new Map(), records = new Map(), operationFiles = new Map();
  let time = Date.now();
  const env = {
    QBANK_SESSION_SECRET: 'a'.repeat(64),
    QBANK_BANKS: JSON.stringify([{ bank_id: bankId, name: packet.name }]), QBANK_UPLOAD_ENABLED: 'true', QBANK_SYNC_ENABLED: 'true',
    QBANK_CLOUD_CREATORS: JSON.stringify(['maintainer-tests']),
    QBANK_MAINTAINERS: JSON.stringify([{ id: 'maintainer-tests', key_sha256: sha256(key), grants: { [bankId]: ['upload', 'merge'] } }]),
    QBANK_DESKTOP_LATEST_PATH: fileURLToPath(new URL('../package.json', import.meta.url)),
  };
  const store = {
    async readState(id) { return states.get(id) ? structuredClone(states.get(id)) : null; },
    async readStateAt(id, revision) { return states.get(`${id}/${revision}`) ? structuredClone(states.get(`${id}/${revision}`)) : null; },
    async listStates(id) { return [...states.values()].filter(s => s.bank_id === id).sort((a, b) => b.revision - a.revision).map(s=>structuredClone(s)); },
    async createState(state) { const current = states.get(state.bank_id); if (current && current.revision >= state.revision) return false; states.set(state.bank_id, structuredClone(state)); states.set(`${state.bank_id}/${state.revision}`, structuredClone(state)); return true; },
    async createSubmission(path, record) { if (records.has(path)) return { record: records.get(path), created: false }; records.set(path, record); return { record, created: true }; },
    async readOperations(id) { return operationFiles.has(id) ? structuredClone(operationFiles.get(id)) : null; },
    async writeOperations(value) { operationFiles.set(value.bank_id, structuredClone(value)); return true; },
  };
  const handler = createHandler({ env: () => env, store, clock: () => time, parseDelta, validateStandardQuestion, parseModelReply });
  const call = async (method, path, body, token, extraHeaders = {}) => {
    const response = await handler({ httpMethod: method, path, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...extraHeaders }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.statusCode, data: JSON.parse(response.body) };
  };
  const login = async () => (await call('POST', '/v1/auth/desktop', { key })).data.access_token;
  return { env, states, records, call, login, advance: seconds => { time += seconds * 1000; } };
}

function confirmed(text = fixture) { return encodeUpload(text); }

test('health reports the self-hosted current protocol and never exposes secrets', async () => {
  const s = setup();
  const health = await s.call('GET', '/health');
  assert.equal(health.status, 200);
  assert.deepEqual(health.data.auth_checks, { QBANK_SESSION_SECRET: 'ok', QBANK_BANKS: 'ok' });
  assert.ok(health.data.capabilities.includes('confirmed-upload-v1'));
  assert.equal((await s.call('POST', '/v1/auth/wechat-login', { login_code: 'removed' })).status, 404);
  assert.ok(!JSON.stringify(health).includes(s.env.QBANK_SESSION_SECRET));
});

test('desktop auth is required and upload accepts only the current confirmed package', async () => {
  const s = setup();
  assert.equal((await s.call('POST', '/v1/uploads', confirmed())).status, 401);
  const token = await s.login();
  assert.equal((await s.call('POST', '/v1/uploads', confirmed(), token)).status, 409);
  assert.equal(s.records.size,0);
  const seed = { ...JSON.parse(packet.payload), question_id: randomUUID(), stem: 'Initial base question', status: 'verified' };
  assert.equal((await s.call('POST', `/v1/banks/${bankId}/seed`, { base_revision: 0, questions: [seed] }, token)).status, 200);
  const uploaded = await s.call('POST', '/v1/uploads', confirmed(), token);
  assert.equal(uploaded.status, 201);
  assert.equal(uploaded.data.receipt.status, 'merged');
  assert.equal((await s.call('POST', '/v1/uploads', confirmed(), token)).data.receipt.status, 'duplicate');
  assert.equal((await s.call('POST', '/v1/uploads', { format: 'qbank-upload-1', data: 'removed' }, token)).status, 422);
});

test('bad packages and stale sessions fail closed without creating records', async () => {
  const s = setup(), token = await s.login(), good = confirmed();
  for (const value of [{ ...good, package: { ...good.package, data: `${good.package.data}$` } }, { ...good, package: { ...good.package, sha256: '0'.repeat(64) } }])
    assert.equal((await s.call('POST', '/v1/uploads', value, token)).status, 422);
  assert.equal((await s.call('GET', '/v1/me', undefined, `${token}x`)).status, 401);
  s.advance(LIMITS.sessionSeconds);
  assert.equal((await s.call('GET', '/v1/me', undefined, token)).status, 401);
  assert.equal(s.records.size, 0);
});
test('upload requires the current client version and rejects legacy or stale clients', async () => {
  const s = setup(), token = await s.login();
  const seed = { ...JSON.parse(packet.payload), question_id: randomUUID(), stem: 'Version gate baseline', status: 'verified' };
  assert.equal((await s.call('POST', `/v1/banks/${bankId}/seed`, { base_revision: 0, questions: [seed] }, token)).status, 200);
  const missing = confirmed();
  delete missing.version;
  let result = await s.call('POST', '/v1/uploads', missing, token);
  assert.equal(result.status, 422);
  assert.equal(result.data.error.code, 'CLIENT_VERSION_REQUIRED');
  assert.equal(s.records.size, 0);
  result = await s.call('POST', '/v1/uploads', { ...confirmed(), version: '0.0.0' }, token);
  assert.equal(result.status, 426);
  assert.equal(result.data.error.code, 'CLIENT_VERSION_OUTDATED');
  assert.equal(s.records.size, 0);
  result = await s.call('POST', '/v1/uploads', confirmed(), token);
  assert.equal(result.status, 201);
});
test('upload accepts failed 0.2.34 drafts whose explanation already includes the audit URL', async () => {
  const s = setup(), token = await s.login();
  const seedQuestion = { ...JSON.parse(packet.payload), question_id: randomUUID(), stem: 'Inline audit URL baseline', status: 'verified' };
  assert.equal((await s.call('POST', `/v1/banks/${bankId}/seed`, { base_revision: 0, questions: [seedQuestion] }, token)).status, 200);
  const legacy = JSON.parse(fixture), q = JSON.parse(legacy.payload);
  const url = /审核依据：(\S+)/.exec(q.explanation)[1];
  q.explanation = `官方说明：${url}`;
  legacy.payload = JSON.stringify(q);
  legacy.sha256 = sha256(legacy.payload);
  const result = await s.call('POST', '/v1/uploads', encodeUpload(JSON.stringify(legacy)), token);
  assert.equal(result.status, 201, JSON.stringify(result.data));
  assert.equal(result.data.receipt.status, 'merged');
});
test('temporary legacy review accepts an old client without source_url and then expires', async () => {
  const s = setup(), token = await s.login();
  const seedQuestion = { ...JSON.parse(packet.payload), question_id: randomUUID(), stem: 'Legacy review baseline', status: 'verified' };
  assert.equal((await s.call('POST', `/v1/banks/${bankId}/seed`, { base_revision: 0, questions: [seedQuestion] }, token)).status, 200);
  s.env.QBANK_LEGACY_UPLOAD_REVIEW_UNTIL = String(Date.now() + 60_000);
  const legacy = JSON.parse(fixture), q = JSON.parse(legacy.payload);
  q.explanation = '旧版提示词录入，没有审核依据网页链接。';
  q.issues = ['旧版提示词录入'];
  legacy.payload = JSON.stringify(q);
  legacy.sha256 = sha256(legacy.payload);
  const oldClient = encodeUpload(JSON.stringify(legacy));
  delete oldClient.version;
  const accepted = await s.call('POST', '/v1/uploads', oldClient, token);
  assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
  assert.equal(accepted.data.merge.added_count, 1);
  s.env.QBANK_LEGACY_UPLOAD_REVIEW_UNTIL = '1';
  assert.equal((await s.call('POST', '/v1/uploads', oldClient, token)).status, 422);
});

test('disabled version sync cannot accept a submission into a pending queue',async()=>{
 const s=setup(),token=await s.login();s.env.QBANK_SYNC_ENABLED='false';
 const result=await s.call('POST','/v1/uploads',confirmed(),token);
 assert.equal(result.status,503);assert.equal(result.data.error.code,'SYNC_DISABLED');assert.equal(s.records.size,0);
});

test('web reads require a proof-of-work token and return an AES-GCM envelope', async () => {
  const s = setup(), login = await s.login();
  const seed = { ...JSON.parse(packet.payload), question_id: randomUUID(), stem: 'Web encrypted question', status: 'verified' };
  assert.equal((await s.call('POST', `/v1/banks/${bankId}/seed`, { base_revision: 0, questions: [seed] }, login)).status, 200);
  const challenge = await s.call('GET', '/v1/web/challenge');
  assert.equal(challenge.status, 200);
  assert.ok(challenge.data.challenge && challenge.data.token);
  let nonce = 0;
  while (webGate.leadingZeroBits(createHash('sha256').update(`${challenge.data.challenge}:${nonce}`).digest()) < challenge.data.difficulty) nonce += 1;
  const grant = await s.call('POST', '/v1/web/grant', { challenge: challenge.data.challenge, nonce: String(nonce), token: challenge.data.token });
  assert.equal(grant.status, 200);
  assert.ok(grant.data.token);
  const blocked = await s.call('GET', `/v1/web/banks/${bankId}/question-file`);
  assert.equal(blocked.status, 403);
  const response = await s.call('GET', `/v1/web/banks/${bankId}/question-file`, undefined, undefined, {'x-qbank-read-token': grant.data.token});
  assert.equal(response.status, 200);
  assert.equal(response.data.format, 'qbank-web-cipher-1');
  assert.ok(response.data.ciphertext && response.data.iv && response.data.tag);
  const key = createHash('sha256').update(`qbank-web-cipher-1:${grant.data.token}`).digest();
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(response.data.iv, 'base64url'));
  decipher.setAAD(Buffer.from(`qbank-web-cipher-1:${bankId}`));
  decipher.setAuthTag(Buffer.from(response.data.tag, 'base64url'));
  const plain = Buffer.concat([decipher.update(Buffer.from(response.data.ciphertext, 'base64url')), decipher.final()]);
  const wrapper = JSON.parse(plain.toString('utf8'));
  assert.equal(wrapper.format, 'qbank-cloud-file-1');
});
