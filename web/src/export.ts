import {zipSync, strToU8} from 'fflate';
import type {CloudManifest} from '../../desktop/shared/sync.ts';
import {recordedTime, sha256} from '../../desktop/shared/intake.ts';
import {answerText, typeNames, type Question} from '../../miniprogram/miniprogram/core/search.ts';

export type ExportFormat = 'docx' | 'docx-study' | 'docx-exam' | 'docx-answers' | 'xlsx' | 'json' | 'jsonl' | 'package';
export type ExportScope = 'all' | 'range' | 'revision';

export const FORMAT_LABELS: Record<ExportFormat, string> = {
  docx: '标准 Word（.docx）',
  'docx-study': 'Word 学习版（含答案解析）',
  'docx-exam': 'Word 试卷版（无答案）',
  'docx-answers': 'Word 独立答案版',
  xlsx: '标准 Excel（.xlsx）',
  json: '标准 JSON（.json）',
  jsonl: '标准 JSONL（.jsonl）',
  package: '离线题库包（.qbank.zip）',
};

const FIELD_HEADERS = [
  '外部编号', '题型', '题库', '章节', '题干',
  '选项A', '选项B', '选项C', '选项D', '选项E', '选项F', '选项G', '选项H',
  '答案', '解析', '标签', '难度', '适用版本', '来源说明', '系统ID', '基准修订号',
];

function safeXml(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function answerTextOf(question: Question): string {
  return answerText(question);
}

function typeLabel(type: string): string {
  return typeNames[type as keyof typeof typeNames] || type || '判断';
}

function difficultyLabel(value: unknown): string {
  return value === 'easy' ? '简单' : value === 'medium' ? '中等' : value === 'hard' ? '困难' : '';
}

function questionRecord(question: Question): string {
  return JSON.stringify({
    schema_version: question.schema_version,
    recorded_at: question.recorded_at ?? null,
    recorded_at_source: question.recorded_at_source ?? null,
    updated_at: question.updated_at ?? null,
    sources: question.sources || [],
    issues: question.issues || [],
    status: question.status,
    option_ids: question.options.map(option => option.option_id),
  });
}

function fields(question: Question): string[] {
  const text = (value: unknown) => typeof value === 'string' ? value : '';
  const options = Array.from('ABCDEFGH', key => question.options.find(option => option.key === key)?.content || '');
  return [
    text(question.external_id),
    typeLabel(text(question.type)),
    text(question.bank),
    text(question.chapter),
    text(question.stem),
    ...options,
    typeof question.answer === 'boolean' ? (question.answer ? '正确' : '错误') : Array.isArray(question.answer) ? question.answer.join('|') : '',
    text(question.explanation),
    (Array.isArray(question.tags) ? question.tags.filter(tag => typeof tag === 'string') : []).join('|'),
    difficultyLabel(question.difficulty),
    text(question.applicable_version),
    text(question.source_note),
    text(question.question_id),
    String(question.base_revision ?? ''),
  ];
}

function textRun(text: string, bold = false): string {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line, index) => `${index ? '<w:br/>' : ''}<w:t xml:space="preserve">${safeXml(line)}</w:t>`)
    .join('');
  return `<w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="Times New Roman"/><w:sz w:val="24"/>${bold ? '<w:b/>' : ''}</w:rPr>${lines}</w:r>`;
}

function textParagraph(text: string, bold = false): string {
  return `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>${textRun(text, bold)}</w:p>`;
}

function printParagraph(text: string): string {
  return `<w:p><w:pPr><w:spacing w:after="160"/></w:pPr><w:r><w:t xml:space="preserve">${safeXml(text).replace(/\n/g, '</w:t><w:br/><w:t xml:space="preserve">')}</w:t></w:r></w:p>`;
}

function minimalDocx(body: string, top: number, bottom: number, left: number, right: number): Uint8Array {
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="${top}" w:right="${right}" w:bottom="${bottom}" w:left="${left}"/></w:sectPr></w:body></w:document>`;
  return zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': strToU8(document),
  }, {level: 6});
}

function recommendedAnswer(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value ? '正确' : '错误';
  if (Array.isArray(value)) {
    const items = value.filter((item): item is string => typeof item === 'string');
    return items.length ? items.join('，') : null;
  }
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number') return String(value);
  return null;
}

const AUDIT_PREFIXES = ['核对答案：', '答案核对：', '复核状态：', '复核结果：', '核对状态：', '审核状态：', '审校状态：', '核验状态：', '答案状态：'];
const REFERENCE_HEADINGS = ['官方核对依据', '官方核验依据', '官方核查依据', '官方依据', '官方资料', '官方参考', '核对依据', '核验依据', '资料依据', '参考资料', '参考来源', '参考链接', '资料来源', '来源链接', '引用来源', '引用依据', '引用链接', '固定资料版本', 'OpenHarmony固定资料版本', 'Official evidence', 'References', 'Sources'];

function isAuditPrefix(line: string): boolean {
  return AUDIT_PREFIXES.some(prefix => line.startsWith(prefix));
}

function isReferenceHeading(line: string): boolean {
  const heading = line.trim().replace(/[\s：:。.]+$/g, '').trim();
  return REFERENCE_HEADINGS.some(value => heading.toLowerCase() === value.toLowerCase());
}

function isReferenceLine(line: string): boolean {
  const containsUrl = line.includes('http://') || line.includes('https://');
  return (containsUrl && ['简介：', '组件导航', '官方核对依据：', '官方核验依据：', '官方核查依据：', '华为开发者官方资料：', '官方资料：', '参考资料：', '参考来源：', '资料来源：', '来源：', '链接：'].some(prefix => line.startsWith(prefix)))
    || line.startsWith('OpenHarmony固定资料版本');
}

function stripExportLinks(line: string): string {
  return line
    .replace(/!?\[[^\]]*\]\(\s*https?:\/\/[^)]+\)/g, '')
    .replace(/https?:\/\/[^\s)\]>]+/g, '');
}

function cleanExportExplanation(value: string): string | null {
  const normalized = value
    .replace(/&#x20;|&#X20;|&#xA0;|&#xa0;|&#XA0;|&#160;|&nbsp;/g, ' ')
    .replace(/\\\r\n|\\\n/g, '\n')
    .replace(/\u00a0|\u3000/g, ' ')
    .replace(/\r/g, '\n');
  const result: string[] = [];
  let inReferences = false;
  for (const rawLine of normalized.split('\n')) {
    let line = rawLine.trim().replace(/\\+$/g, '').trim();
    if (!line) continue;
    if (isReferenceHeading(line)) inReferences = true;
    if (inReferences) continue;
    for (;;) {
      if (line.startsWith('答案解析：')) line = line.slice(5).trim();
      else if (line.startsWith('解析：')) line = line.slice(3).trim();
      else if (isAuditPrefix(line)) {
        const index = line.indexOf('解析：');
        line = index >= 0 ? line.slice(index + 3).trim() : '';
      } else break;
      if (!line) break;
    }
    if (!line || isAuditPrefix(line)) continue;
    if (isReferenceHeading(line)) { inReferences = true; continue; }
    if (line.includes('题源文字答案') || line.includes('未发现相反依据') || line.includes('复核状态')) continue;
    if (isReferenceLine(line)) continue;
    const cleaned = stripExportLinks(line).trim().replace(/^[\s：:、；;\-]+|[\s：:、；;\-]+$/g, '');
    if (cleaned) result.push(cleaned);
  }
  return result.length ? result.join('\n') : null;
}

function kindLabel(kind: unknown): string {
  return kind === 'single' ? '单选题' : kind === 'multiple' ? '多选题' : kind === 'true_false' ? '判断题' : kind === 'programming' ? '编程题' : '题目';
}

function recommendedDocx(questions: Question[]): Uint8Array {
  let body = '';
  questions.forEach((question, index) => {
    body += `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>${textRun(`${index + 1}.`, false)}${textRun(`【${kindLabel(question.type)}】`, true)}${textRun(String(question.stem ?? ''), false)}</w:p>`;
    if (question.type === 'single' || question.type === 'multiple') {
      for (const option of question.options) body += textParagraph(`${option.key}.${option.content}`, false);
    }
    const answer = recommendedAnswer(question.answer);
    if (answer) body += textParagraph(`答案：${answer}`, false);
    const explanation = cleanExportExplanation(String(question.explanation ?? ''));
    if (explanation) body += textParagraph(`答案解析：${explanation}`, false);
    if (index + 1 < questions.length) body += '<w:p/>';
  });
  return minimalDocx(body, 1440, 1440, 1800, 1800);
}

function printDocx(name: string, questions: Question[], mode: 'docx-study' | 'docx-exam' | 'docx-answers'): Uint8Array {
  const label = mode === 'docx-exam' ? '试卷' : mode === 'docx-answers' ? '参考答案' : '学习资料';
  let body = printParagraph(`${name} · ${label}`);
  questions.forEach((question, index) => {
    const answer = typeof question.answer === 'boolean'
      ? question.answer ? '正确' : '错误'
      : Array.isArray(question.answer) ? question.answer.filter((item): item is string => typeof item === 'string').join('、') : '尚未确定';
    if (mode !== 'docx-answers') {
      body += printParagraph(`${index + 1}. ${question.stem}`);
      for (const option of question.options) body += printParagraph(`${option.key}. ${option.content}`);
    }
    if (mode === 'docx-exam') body += printParagraph('作答：________________');
    else {
      body += printParagraph(`${mode === 'docx-answers' ? `${index + 1}. ` : ''}答案：${answer}${question.status !== 'verified' ? '（此答案仅供参考）' : ''}`);
      if (mode === 'docx-study' && question.explanation) body += printParagraph(`解析：${question.explanation}`);
    }
  });
  return minimalDocx(body, 1000, 1000, 1000, 1000);
}

export function buildDocx(name: string, questions: Question[], format: ExportFormat): Uint8Array {
  if (!questions.length) throw new Error('当前范围没有可导出的题目');
  if (format === 'docx-study' || format === 'docx-exam' || format === 'docx-answers') return printDocx(name, questions, format);
  return recommendedDocx(questions);
}

function xlsxCell(reference: string, value: string): string {
  return `<c r="${reference}" t="inlineStr"><is><t xml:space="preserve">${safeXml(value)}</t></is></c>`;
}

function xlsxColumn(index: number): string {
  let result = '';
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) result = String.fromCharCode(65 + ((value - 1) % 26)) + result;
  return result;
}

export function buildXlsx(name: string, questions: Question[]): Uint8Array {
  if (!questions.length) throw new Error('当前范围没有可导出的题目');
  const columns = FIELD_HEADERS.length + 1;
  const rows: string[] = [];
  rows.push(`<row r="1">${[...FIELD_HEADERS, '记录元数据'].map((header, index) => xlsxCell(`${xlsxColumn(index)}1`, header)).join('')}</row>`);
  questions.forEach((question, rowIndex) => {
    const values = [...fields(question), questionRecord(question)];
    rows.push(`<row r="${rowIndex + 2}">${values.map((value, column) => {
      if (value.length > 32767) throw new Error(`${question.external_id || question.question_id} 字段过长，Excel 单元格不能超过 32767 字符，请使用 JSONL 或离线包`);
      return xlsxCell(`${xlsxColumn(column)}${rowIndex + 2}`, value);
    }).join('')}</row>`);
  });
  const cols = `<cols>${Array.from({length: columns}, (_, index) => `<col min="${index + 1}" max="${index + 1}" width="${index === 4 ? 65 : 20}" customWidth="1"/>`).join('')}</cols>`;
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" xSplit="5" topLeftCell="F2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>${cols}<sheetData>${rows.join('')}</sheetData></worksheet>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="题目" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  return zipSync({
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(workbook),
    'xl/_rels/workbook.xml.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`),
    'xl/worksheets/sheet1.xml': strToU8(sheet),
  }, {level: 6});
}

export function buildJson(questions: Question[]): string {
  if (!questions.length) throw new Error('当前范围没有可导出的题目');
  return JSON.stringify(questions, null, 2) + '\n';
}

export function buildJsonl(questions: Question[]): string {
  if (!questions.length) throw new Error('当前范围没有可导出的题目');
  return questions.map(question => JSON.stringify(question)).join('\n') + '\n';
}

export function buildPackage(manifest: CloudManifest, questions: Question[]): Uint8Array {
  if (!questions.length) throw new Error('空题库不能制作离线包');
  const payload = buildJsonl(questions);
  const payloadBytes = strToU8(payload);
  const digest = sha256(payload);
  const file = {path: 'questions.jsonl', sha256: digest, size: payloadBytes.length};
  const packageManifest = {
    schema_version: '1.0',
    bank_id: manifest.bank_id,
    name: manifest.name,
    release_id: digest,
    release_version: manifest.release_version,
    published_at: manifest.updated_at,
    merged_at: manifest.merged_at ?? null,
    release_name: manifest.release_name || `${manifest.name}_网页导出_${manifest.release_version_label || `v${manifest.release_version}`}`,
    min_app_version: questions.some(question => question.schema_version === '1.1') ? '0.2.7' : '0.1.0',
    question_count: questions.length,
    files: [file],
  };
  return zipSync({
    'manifest.json': strToU8(JSON.stringify(packageManifest, null, 2)),
    'questions.jsonl': payloadBytes,
  }, {level: 6});
}

export function filterByRecordedRange(questions: Question[], startAt: string, endBefore: string): Question[] {
  const start = Date.parse(startAt), end = Date.parse(endBefore);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) return [];
  return questions.filter(question => {
    const at = recordedTime(question as unknown as {recorded_at?: string | null; sources?: Record<string, unknown>[]});
    if (!at) return false;
    const time = Date.parse(at);
    return Number.isFinite(time) && time >= start && time < end;
  });
}

export function resultFileName(name: string, count: number, format: ExportFormat, label = '导出'): string {
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, '_').replace(/^[_ .-]+|[_ .-]+$/g, '').slice(0, 48) || '题库';
  const now = new Date(), pad = (value: number) => String(value).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const extension = format === 'docx' || format.startsWith('docx-') ? 'docx' : format === 'package' ? 'qbank.zip' : format;
  return `${safe}_${stamp}_${count}题_${label}.${extension}`;
}

export function downloadBytes(bytes: Uint8Array, filename: string, mime = 'application/octet-stream'): void {
  const blob = new Blob([bytes as unknown as BlobPart], {type: mime});
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function downloadText(text: string, filename: string, mime = 'text/plain;charset=utf-8'): void {
  downloadBytes(new TextEncoder().encode(text), filename, mime);
}
