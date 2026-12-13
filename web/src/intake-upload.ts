import type {CloudManifest} from '../../desktop/shared/sync.ts';
import {packText} from '../../desktop/shared/codec.ts';
import {
  deltaPackage, parseModelReply, toQuestion, uuidFromBytes, validateStandardQuestion,
  type IntakeQuestion, type ModelReply,
} from '../../desktop/shared/intake.ts';

export const UPLOAD_LIMITS = {expandedBytes: 4 * 1024 * 1024, compressedBytes: 512 * 1024};

export function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return uuidFromBytes(crypto.getRandomValues(new Uint8Array(16)));
}

export type ConfirmedUpload = {
  reply: ModelReply;
  question: IntakeQuestion;
  deltaText: string;
  body: {format: 'qbank-confirmed-upload-1'; package: ReturnType<typeof packText>};
};

/** Build the exact confirmed upload package accepted by qbank-auth. */
export function buildConfirmedUpload(
  bank: Pick<CloudManifest, 'bank_id' | 'name'>,
  text: string,
  at = new Date().toISOString(),
  batchId = newId(),
  makeId = newId,
): ConfirmedUpload {
  const reply = parseModelReply(text);
  const question = toQuestion(reply, bank.name, makeId, at);
  validateStandardQuestion(question, bank.name);
  const deltaText = deltaPackage(bank.bank_id, bank.name, batchId, [question], at);
  const envelope = packText(deltaText, 'qbank-upload-1', UPLOAD_LIMITS);
  return {
    reply,
    question,
    deltaText,
    body: {format: 'qbank-confirmed-upload-1', package: envelope},
  };
}
