import type {Question} from './types';
import type {PendingReview} from './review-panel';

export type ReviewChange = {
  question_id: string;
  status?: string;
  explanation?: string;
  issues?: string[];
  expected_base_revision?: number;
  delete?: true;
};

export const REVIEW_CHANGES_PER_REQUEST = 200;

export function pendingReviewChanges(records: PendingReview[]): ReviewChange[] {
  return records.map(record => record.delete_requested
    ? {question_id: record.question_id, delete: true, expected_base_revision: record.expected_base_revision}
    : {question_id: record.question_id, status: record.question.status, explanation: record.question.explanation,
        issues: record.question.issues, expected_base_revision: record.expected_base_revision});
}

/** All questions not yet marked verified, regardless of the active search/filter. */
export function unverifiedReviewChanges(questions: Question[]): ReviewChange[] {
  return questions.filter(question => question.status !== 'verified')
    .map(question => ({question_id: question.question_id, status: 'verified',
      expected_base_revision: question.base_revision}));
}

export function chunkReviewChanges(changes: ReviewChange[], size = REVIEW_CHANGES_PER_REQUEST): ReviewChange[][] {
  if (!Number.isSafeInteger(size) || size < 1) throw Error('每批审核数量无效');
  const chunks: ReviewChange[][] = [];
  for (let i = 0; i < changes.length; i += size) chunks.push(changes.slice(i, i + size));
  return chunks;
}
