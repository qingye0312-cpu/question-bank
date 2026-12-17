import test from 'node:test';
import assert from 'node:assert/strict';
import {sha256, parseDelta} from '../desktop/shared/intake.ts';
import {unpackText} from '../desktop/shared/codec.ts';
import {buildConfirmedUpload, buildConfirmedUploadBatch, UPLOAD_LIMITS} from '../web/src/intake-upload.ts';
import {APP_VERSION} from '../desktop/src/generated/client-assets.ts';

const bank = {bank_id: 'ad50971f-66af-51c2-bb0e-dc798b03b369', name: 'HarmonyOS 初级认证'};
const at = '2026-12-14T00:40:00.000Z';
const batch = '11111111-2222-4333-8444-555555555555';
let sequence = 0;
const id = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`;
const sample = JSON.stringify({
  format: 'qbank-photo-question-1', type: 'single', stem: '网页录题验收题干',
  options: [{key: 'A', content: '选项 A'}, {key: 'B', content: '选项 B'}],
  answer: ['A'], answer_origin: 'inferred', explanation: '解析文字',
  source_url: 'https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/arkts-state',
  model: {name: '验收模型', version: '1.0', version_source: 'user'}, warnings: [],
});

test('web intake builds the same confirmed upload package accepted by qbank-auth', () => {
  sequence = 0;
  const built = buildConfirmedUpload(bank, sample, at, batch, id);
  assert.equal(built.body.format, 'qbank-confirmed-upload-1');
  assert.equal(built.body.version, APP_VERSION);
  assert.equal(built.body.package.format, 'qbank-upload-1');
  assert.equal(built.body.package.encoding, 'gzip+base64');
  assert.equal(built.body.package.sha256, sha256(built.deltaText));
  assert.equal(unpackText(built.body.package, 'qbank-upload-1', UPLOAD_LIMITS), built.deltaText);
  const parsed = parseDelta(built.deltaText);
  assert.equal(parsed.delta.bank_id, bank.bank_id);
  assert.equal(parsed.delta.batch_id, batch);
  assert.equal(parsed.delta.question_count, 1);
  assert.equal(parsed.questions[0].bank, bank.name);
  assert.equal(parsed.questions[0].status, 'unreviewed');
  assert.equal(parsed.questions[0].base_revision, 1);
  assert.equal(parsed.questions[0].sources[0].kind, 'model_reply');
  assert.equal(parsed.questions[0].options.length, 2);
  assert.equal(new Set(parsed.questions[0].options.map(option => option.option_id)).size, 2);
});


test('web intake packages multiple questions into one atomic upload batch', () => {
  sequence = 0;
  const second = JSON.stringify({
    format: 'qbank-photo-question-1', type: 'single', stem: '第二道网页批次题',
    options: [{key: 'A', content: '选项 A'}, {key: 'B', content: '选项 B'}],
    answer: ['B'], answer_origin: 'inferred', explanation: '第二题解析',
    source_url: 'https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/arkts-state',
    model: {name: '验收模型', version: '1.0', version_source: 'user'}, warnings: [],
  });
  const built = buildConfirmedUploadBatch(bank, [sample, second], at, batch, id);
  assert.equal(built.questions.length, 2);
  assert.equal(built.replies.length, 2);
  assert.equal(built.questions[0].stem, '网页录题验收题干');
  assert.equal(built.questions[1].stem, '第二道网页批次题');
  assert.notEqual(built.questions[0].question_id, built.questions[1].question_id);
  const parsed = parseDelta(built.deltaText);
  assert.equal(parsed.delta.question_count, 2);
  assert.equal(parsed.questions.length, 2);
  assert.equal(parsed.questions[1].answer[0], 'B');
  assert.equal(unpackText(built.body.package, 'qbank-upload-1', UPLOAD_LIMITS), built.deltaText);
});

test('web intake rejects incomplete model replies before creating a package', () => {
  assert.throws(() => buildConfirmedUpload(bank, '{"format":"qbank-photo-question-1"}', at, batch, id));
  assert.throws(() => buildConfirmedUpload(bank, 'not json', at, batch, id));
  const missingAnswer = JSON.parse(sample);
  delete missingAnswer.answer;
  assert.throws(() => buildConfirmedUpload(bank, JSON.stringify(missingAnswer), at, batch, id));
});
