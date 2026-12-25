import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chunkReviewChanges, pendingReviewChanges, unverifiedReviewChanges} from '../desktop/src/review-bulk.ts';

test('all-unreviewed approval targets every non-verified question and carries its revision', () => {
  const changes = unverifiedReviewChanges([
    {question_id: 'verified', status: 'verified', base_revision: 1},
    {question_id: 'unreviewed', status: 'unreviewed', base_revision: 2},
    {question_id: 'needs-review', status: 'needs_review', base_revision: 3},
  ]);
  assert.deepEqual(changes, [
    {question_id: 'unreviewed', status: 'verified', expected_base_revision: 2},
    {question_id: 'needs-review', status: 'verified', expected_base_revision: 3},
  ]);
});

test('pending review changes keep staged fields and delete requests', () => {
  const question = {question_id: 'q1', status: 'needs_review', explanation: '解析', issues: ['待核对']};
  const changes = pendingReviewChanges([
    {bank_id: 'b', question_id: 'q1', question, note: '', created_at: '', expected_base_revision: 7, delete_requested: false},
    {bank_id: 'b', question_id: 'q2', question, note: '', created_at: '', expected_base_revision: 9, delete_requested: true},
  ]);
  assert.deepEqual(changes, [
    {question_id: 'q1', status: 'needs_review', explanation: '解析', issues: ['待核对'], expected_base_revision: 7},
    {question_id: 'q2', delete: true, expected_base_revision: 9},
  ]);
});

test('bulk review changes are chunked below the server review limit', () => {
  const changes = Array.from({length: 401}, (_, i) => ({question_id: String(i), status: 'verified'}));
  const chunks = chunkReviewChanges(changes);
  assert.deepEqual(chunks.map(chunk => chunk.length), [200, 200, 1]);
  assert.equal(chunks.flat().length, 401);
  assert.throws(() => chunkReviewChanges(changes, 0), /每批审核数量无效/);
});

test('the unverified button is wired to a long press confirmation and bulk upload', () => {
  const source = fs.readFileSync(new URL('../desktop/src/main.tsx', import.meta.url), 'utf8');
  assert.match(source, /title="仅显示未核对和此答案仅供参考的题目"[^>]*onPointerDown=\{startReviewPress\}/);
  assert.match(source, /onPointerUp=\{cancelReviewPress\}/);
  assert.match(source, /reviewPress\.current\.timer=window\.setTimeout/);
  assert.match(source, /setModal\('review-all'\)/);
  assert.match(source, /统一审核通过所有题目/);
  assert.match(source, /void approveAllUnverified\(\)/);
  assert.match(source, /chunkReviewChanges\(changes\)/);
  assert.match(source, /\/v1\/banks\/\$\{id\}\/review/);
});
