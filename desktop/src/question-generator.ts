import type {Question} from './types';

export type GeneratorKind = 'single' | 'multiple' | 'true_false';

export type OptionEvidence = {
  kind: 'generated_option_evidence';
  option_key: string;
  url: string;
  title: string;
  quote: string;
  source_question_id: string;
  source_bank_id: string;
};

export type GeneratedQuestion = Question;

export type GeneratorSettings = {
  sourceBankId: string;
  sourceBankName: string;
  targetBankName: string;
  kind: GeneratorKind;
  count: number;
  at?: string;
  id?: () => string;
};

const LINK_KEYS = ['url', 'link', 'href', 'source_url'] as const;
const MAX_LINK_LENGTH = 2048;

function clean(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

export function isEvidenceLink(value: string): boolean {
  const text = value.trim();
  if (!text || text.length > MAX_LINK_LENGTH) return false;
  try {
    const parsed = new URL(text);
    return ['http:', 'https:', 'file:', 'qbank:'].includes(parsed.protocol);
  } catch {
    return false;
  }
}

export function questionEvidenceLink(bankId: string, questionId: string): string {
  return `qbank://question/${encodeURIComponent(bankId)}/${encodeURIComponent(questionId)}`;
}

function urlsIn(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  const matches = value.match(/(?:https?:\/\/|file:\/\/|qbank:\/\/)[^\s<>"']+/gi) || [];
  return matches.map(item => item.replace(/[),.;!?]+$/, '')).filter(isEvidenceLink);
}

function sourceUrl(question: Question, bankId: string): string {
  for (const source of question.sources || []) {
    for (const key of LINK_KEYS) {
      const value = source[key];
      if (typeof value === 'string' && isEvidenceLink(value)) return value.trim();
    }
    const found = urlsIn(source.raw_text).at(0) || urlsIn(source.note).at(0);
    if (found) return found;
  }
  const fromNote = urlsIn(question.source_note).at(0);
  return fromNote || questionEvidenceLink(bankId, question.question_id);
}

function sourceTitle(question: Question): string {
  const external = clean(question.external_id);
  const chapter = clean(question.chapter);
  return [external || question.question_id.slice(0, 8), chapter].filter(Boolean).join(' · ') || '题库原题';
}

function sourceQuote(question: Question, optionContent = ''): string {
  return clean(question.explanation) || clean(optionContent) || clean(question.stem);
}

function sourceCandidates(questions: Question[], kind: GeneratorKind): Question[] {
  const usable = questions.filter(question => {
    if (!question.stem.trim() || question.type === 'programming') return false;
    if (kind === 'true_false') return typeof question.answer === 'boolean';
    if (kind === 'multiple') return question.type === 'multiple' && question.options.length >= 2 && Array.isArray(question.answer) && question.answer.length >= 2;
    return (question.type === 'single' && Array.isArray(question.answer) && question.answer.length === 1)
      || (question.type === 'true_false' && typeof question.answer === 'boolean');
  });
  return usable;
}

function rotate<T>(items: T[], offset: number): T[] {
  if (!items.length) return [];
  const start = offset % items.length;
  return items.slice(start).concat(items.slice(0, start));
}

function generatedSource(at: string, settings: GeneratorSettings, sourceIds: string[]): Record<string, unknown> {
  return {
    kind: 'generated_question',
    strategy: 'local-material-variation-v1',
    source_bank_id: settings.sourceBankId,
    source_question_ids: sourceIds,
    recorded_at: at,
    note: '由已有题库资料生成，保存前必须逐项核对答案和依据链接。',
  };
}

function evidenceFor(
  optionKey: string,
  optionContent: string,
  source: Question,
  settings: GeneratorSettings,
): OptionEvidence {
  return {
    kind: 'generated_option_evidence',
    option_key: optionKey,
    url: sourceUrl(source, settings.sourceBankId),
    title: sourceTitle(source),
    quote: sourceQuote(source, optionContent),
    source_question_id: source.question_id,
    source_bank_id: settings.sourceBankId,
  };
}

function answerKeys(question: Question): string[] {
  return Array.isArray(question.answer) ? question.answer.filter((key): key is string => typeof key === 'string') : [];
}

function makeQuestion(
  source: Question,
  options: {content: string; source: Question}[],
  answer: string[] | boolean,
  stem: string,
  settings: GeneratorSettings,
  at: string,
  id: () => string,
): GeneratedQuestion {
  const choiceOptions = options.map((item, index) => {
    const key = String.fromCharCode(65 + index);
    return {key, content: item.content, option_id: id()};
  });
  const sources: Record<string, unknown>[] = choiceOptions.map((option, index) =>
    evidenceFor(option.key, option.content, options[index].source, settings));
  sources.push(generatedSource(at, settings, [...new Set(options.map(item => item.source.question_id))]));
  return {
    schema_version: '1.1',
    question_id: id(),
    base_revision: 1,
    recorded_at: at,
    updated_at: at,
    recorded_at_source: 'local',
    type: settings.kind,
    stem,
    options: choiceOptions,
    answer,
    external_id: '',
    bank: settings.targetBankName,
    chapter: source.chapter || '',
    tags: [...new Set([...(source.tags || []), '自动出题'])],
    explanation: source.explanation || `依据题库资料「${source.stem}」生成，请结合每个选项的依据链接复核。`,
    status: 'needs_review',
    difficulty: source.difficulty || 'medium',
    applicable_version: source.applicable_version || '',
    source_note: '本地自动出题 · 每个选项均带依据链接',
    issues: ['自动生成题，请人工核对题干、答案和每个选项的依据链接。'],
    sources,
    attachments: [],
  };
}

function makeSingle(source: Question, index: number, settings: GeneratorSettings, at: string, id: () => string): GeneratedQuestion | null {
  if (source.type === 'true_false' && typeof source.answer === 'boolean') {
    const options = [
      {content: '该说法正确。', source},
      {content: '该说法错误。', source},
    ];
    const answer = source.answer ? ['A'] : ['B'];
    return makeQuestion(source, options, answer,
      `根据题库资料，关于“${clean(source.stem)}”的判断中，正确的是？`, settings, at, id);
  }
  const answers = answerKeys(source);
  if (source.type !== 'single' || answers.length !== 1 || source.options.length < 2) return null;
  const options = rotate(source.options.map(option => ({content: option.content, source})), index);
  const answerIndex = options.findIndex(option => option.content === source.options.find(item => item.key === answers[0])?.content);
  if (answerIndex < 0) return null;
  return makeQuestion(source, options, [String.fromCharCode(65 + answerIndex)],
    `结合已有题库资料，关于“${clean(source.stem)}”，下列哪项结论正确？`, settings, at, id);
}

function makeMultiple(source: Question, index: number, settings: GeneratorSettings, at: string, id: () => string): GeneratedQuestion | null {
  const answers = answerKeys(source);
  if (source.type !== 'multiple' || answers.length < 2 || source.options.length < 2) return null;
  const options = rotate(source.options.map(option => ({content: option.content, source})), index);
  const correctContents = new Set(answers.map(key => source.options.find(option => option.key === key)?.content).filter(Boolean));
  const answer = options.flatMap((option, optionIndex) => correctContents.has(option.content) ? [String.fromCharCode(65 + optionIndex)] : []);
  if (answer.length < 2) return null;
  return makeQuestion(source, options, answer,
    `结合已有题库资料，关于“${clean(source.stem)}”，下列哪些说法可以被资料直接支持？`, settings, at, id);
}

export function buildGeneratedQuestions(questions: Question[], settings: GeneratorSettings): GeneratedQuestion[] {
  const count = Math.max(1, Math.min(10, Math.floor(settings.count)));
  const at = settings.at || new Date().toISOString();
  const id = settings.id || (() => crypto.randomUUID());
  const candidates = sourceCandidates(questions, settings.kind);
  const generated: GeneratedQuestion[] = [];
  for (let index = 0; index < candidates.length && generated.length < count; index += 1) {
    const source = candidates[index];
    const question = settings.kind === 'multiple'
      ? makeMultiple(source, index, settings, at, id)
      : settings.kind === 'single'
        ? makeSingle(source, index, settings, at, id)
        : makeQuestion(source, [], typeof source.answer === 'boolean' ? source.answer : false,
          `根据已有题库资料，以下说法是否成立：${clean(source.stem)}`,
          settings, at, id);
    if (question) generated.push(question);
  }
  return generated;
}

export function optionEvidence(question: Question, optionKey: string): OptionEvidence[] {
  return (question.sources || []).filter((source): source is OptionEvidence =>
    source.kind === 'generated_option_evidence' && source.option_key === optionKey
      && typeof source.url === 'string' && typeof source.title === 'string'
  ) as OptionEvidence[];
}

export function validateGeneratedQuestion(question: Question): string[] {
  if (question.type === 'true_false') return [];
  const errors: string[] = [];
  for (const option of question.options) {
    const records = optionEvidence(question, option.key);
    if (!records.length) {
      errors.push(`选项 ${option.key} 缺少依据链接`);
      continue;
    }
    if (records.some(record => !isEvidenceLink(record.url))) errors.push(`选项 ${option.key} 的依据链接无效`);
  }
  return errors;
}

export function updateOptionEvidence(question: Question, optionKey: string, patch: Partial<OptionEvidence>): Question {
  const sources = [...(question.sources || [])];
  const index = sources.findIndex(source => source.kind === 'generated_option_evidence' && source.option_key === optionKey);
  if (index < 0) return question;
  sources[index] = {...sources[index], ...patch};
  return {...question, sources};
}
