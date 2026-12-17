import type {CloudManifest} from '../../desktop/shared/sync.ts';
import {packText} from '../../desktop/shared/codec.ts';
import {APP_VERSION} from '../../desktop/src/generated/client-assets.ts';
import {
  deltaPackage, parseModelReply, toQuestion, uuidFromBytes, validateStandardQuestion,
  type IntakeQuestion, type ModelReply,
} from '../../desktop/shared/intake.ts';

export const UPLOAD_LIMITS = {expandedBytes: 4 * 1024 * 1024, compressedBytes: 512 * 1024};
const MAX_QUESTIONS = 1000;

export function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return uuidFromBytes(crypto.getRandomValues(new Uint8Array(16)));
}

export type ConfirmedUpload = {
  replies: ModelReply[];
  questions: IntakeQuestion[];
  /** First item aliases kept for single-question callers and tests. */
  reply: ModelReply;
  question: IntakeQuestion;
  deltaText: string;
  body: {format: 'qbank-confirmed-upload-1'; version: string; package: ReturnType<typeof packText>};
};

/** Build one atomic delta package for every question in the local batch. */
export function buildConfirmedUploadBatch(
  bank: Pick<CloudManifest, 'bank_id' | 'name'>,
  texts: string[],
  at = new Date().toISOString(),
  batchId = newId(),
  makeId = newId,
): ConfirmedUpload {
  if (!texts.length) throw new Error('本批次还没有题目');
  if (texts.length > MAX_QUESTIONS) throw new Error(`单次最多上传 ${MAX_QUESTIONS} 题，请分批提交`);
  const replies = texts.map(text => parseModelReply(text));
  const questions = replies.map(reply => {
    const question = toQuestion(reply, bank.name, makeId, at);
    validateStandardQuestion(question, bank.name);
    return question;
  });
  const deltaText = deltaPackage(bank.bank_id, bank.name, batchId, questions, at);
  const envelope = packText(deltaText, 'qbank-upload-1', UPLOAD_LIMITS);
  return {
    replies,
    questions,
    reply: replies[0],
    question: questions[0],
    deltaText,
    body: {format: 'qbank-confirmed-upload-1', version: APP_VERSION, package: envelope},
  };
}

/** Single-question wrapper kept for tests and callers that need one item. */
export function buildConfirmedUpload(
  bank: Pick<CloudManifest, 'bank_id' | 'name'>,
  text: string,
  at = new Date().toISOString(),
  batchId = newId(),
  makeId = newId,
): ConfirmedUpload {
  return buildConfirmedUploadBatch(bank, [text], at, batchId, makeId);
}
