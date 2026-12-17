import test from 'node:test';
import assert from 'node:assert/strict';
import {unzipSync, strFromU8} from 'fflate';
import {buildDocx, buildXlsx, buildJson, buildJsonl, buildPackage, filterByRecordedRange, resultFileName} from '../web/src/export.ts';

const question = {
  schema_version: '1.1', question_id: '11111111-1111-4111-8111-111111111111', base_revision: 1,
  recorded_at: '2026-12-14T00:00:00.000Z', recorded_at_source: 'local', updated_at: '2026-12-14T00:00:00.000Z',
  type: 'single', stem: '导出测试题干', options: [
    {key: 'A', content: '选项甲', option_id: '21111111-1111-4111-8111-111111111111'},
    {key: 'B', content: '选项乙', option_id: '31111111-1111-4111-8111-111111111111'},
  ], answer: ['A'], bank: '导出测试库', external_id: 'X-1', chapter: '第一章', explanation: '导出解析文字',
  tags: ['标签一'], status: 'verified', difficulty: 'easy', applicable_version: 'v1', source_note: '来源',
  issues: [], sources: [], attachments: [],
};
const second = {...question, question_id: '41111111-1111-4111-8111-111111111111', stem: '第二道导出题', external_id: 'X-2', answer: ['B']};
const manifest = {
  bank_id: 'ad50971f-66af-51c2-bb0e-dc798b03b369', name: '导出测试库', revision: 7, release_version: 5,
  release_version_label: 'v5', question_count: 2, minimum_client: '0.2.7', updated_at: '2026-12-14T00:00:00.000Z',
  question_file_sha256: 'a'.repeat(64), question_file_bytes: 100, question_file_format: 'qbank-question-bank-1',
  operations_file_sha256: 'b'.repeat(64), operations_file_bytes: 100, operations_file_format: 'qbank-operations-2',
  merged_at: '2026-12-14T00:00:00.000Z', release_name: '导出测试库 v5', release_id: 'c'.repeat(64),
  rollback_at: null, rollback_of: null,
};

test('web export produces JSONL and an offline package with a matching manifest', () => {
  const text = buildJsonl([question, second]);
  assert.equal(text.trimEnd().split('\n').length, 2);
  assert.equal(JSON.parse(text.split('\n')[0]).stem, '导出测试题干');
  const bytes = buildPackage(manifest, [question, second]);
  const entries = unzipSync(bytes);
  const packageManifest = JSON.parse(strFromU8(entries['manifest.json']));
  assert.equal(packageManifest.name, manifest.name);
  assert.equal(packageManifest.release_version, manifest.release_version);
  assert.equal(packageManifest.question_count, 2);
  assert.equal(packageManifest.files[0].path, 'questions.jsonl');
  assert.equal(packageManifest.files[0].sha256, packageManifest.release_id);
  assert.equal(strFromU8(entries['questions.jsonl']).trimEnd().split('\n').length, 2);
  const json = JSON.parse(buildJson([question, second]));
  assert.equal(json.length, 2);
  assert.equal(json[0].stem, '导出测试题干');
});

test('web export builds valid DOCX and XLSX package structures', () => {
  const docx = unzipSync(buildDocx('导出测试库', [question], 'docx'));
  assert.ok(docx['[Content_Types].xml']);
  assert.ok(docx['word/document.xml']);
  const documentXml = strFromU8(docx['word/document.xml']);
  assert.match(documentXml, /【单选题】/);
  assert.match(documentXml, /导出测试题干/);
  assert.match(documentXml, /A\.选项甲/);
  assert.match(documentXml, /答案：A/);
  assert.match(documentXml, /答案解析：导出解析文字/);
  assert.match(documentXml, /Times New Roman/);
  const xlsx = unzipSync(buildXlsx('导出测试库', [question, second]));
  assert.ok(xlsx['[Content_Types].xml']);
  assert.ok(xlsx['xl/workbook.xml']);
  const sheet = strFromU8(xlsx['xl/worksheets/sheet1.xml']);
  assert.match(sheet, /外部编号/);
  assert.match(sheet, /导出测试题干/);
  assert.match(sheet, /第二道导出题/);
});

test('web export range filtering and file names stay deterministic', () => {
  assert.equal(filterByRecordedRange([question, second], '2026-12-14T00:00:00.000Z', '2026-12-14T00:01:00.000Z').length, 2);
  assert.equal(filterByRecordedRange([question, second], '2026-12-15T00:00:00.000Z', '2026-12-16T00:00:00.000Z').length, 0);
  for (const format of ['docx', 'docx-study', 'xlsx', 'jsonl', 'package']) {
    const name = resultFileName('导出/测试库', 2, format);
    assert.match(name, /\.(?:docx|xlsx|jsonl|qbank\.zip)$/);
    assert.doesNotMatch(name, /[\\/:*?"<>|]/);
  }
});
