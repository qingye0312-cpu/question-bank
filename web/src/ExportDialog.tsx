import {useEffect, useMemo, useState} from 'react';
import {ArrowRight, ChevronDown, Download, FileText, Loader2, X} from 'lucide-react';
import {DateTimePicker} from '../../desktop/src/date-time-picker';
import type {CloudManifest, CloudOperationsFile} from '../../desktop/shared/sync';
import {operationsFilePath, readOperationsFile} from '../../desktop/shared/sync';
import {operationUploader, revisionQuestionSummary, selectRevisionQuestions} from '../../desktop/src/cloud/revision-export';
import {loadBank} from './bank';
import {ApiError, request} from './api';
import {
  FORMAT_LABELS, buildDocx, buildJson, buildJsonl, buildPackage, buildXlsx, downloadBytes, downloadText,
  filterByRecordedRange, resultFileName, type ExportFormat, type ExportScope,
} from './export';
import {authed} from './session';
import {type Question} from '../../miniprogram/miniprogram/core/search';

const FORMATS: ExportFormat[] = ['docx', 'docx-study', 'docx-exam', 'docx-answers', 'xlsx', 'json', 'jsonl', 'package'];
const SCOPES: {value: ExportScope; label: string}[] = [
  {value: 'all', label: '全部题目'},
  {value: 'range', label: '按录入时间'},
  {value: 'revision', label: '按修订版本'},
];

type Revision = ReturnType<typeof readOperationsFile>['revisions'][number];

function dateValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function localIso(date: string, time: string, includeEndMinute = false): string | null {
  const value = new Date(`${date}T${time}:00`);
  if (!Number.isFinite(value.getTime())) return null;
  return new Date(value.getTime() + (includeEndMinute ? 60_000 : 0)).toISOString();
}

function shiftDate(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00`);
  value.setDate(value.getDate() + days);
  return dateValue(value);
}

export function ExportDialog({closing = false, catalog, currentBankId, onClose}: {
  closing?: boolean;
  catalog: CloudManifest[];
  currentBankId: string;
  onClose: () => void;
}) {
  const [bankId, setBankId] = useState(() => catalog.some(bank => bank.bank_id === currentBankId) ? currentBankId : catalog[0]?.bank_id || '');
  const [format, setFormat] = useState<ExportFormat>('docx');
  const [scope, setScope] = useState<ExportScope>('all');
  const [start, setStart] = useState({date: dateValue(new Date()), time: '00:00'});
  const [end, setEnd] = useState({date: dateValue(new Date()), time: '23:59'});
  const [questions, setQuestions] = useState<Question[]>([]);
  const [loadingBank, setLoadingBank] = useState(false);
  const [loadingRevisions, setLoadingRevisions] = useState(false);
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [selectedRevisions, setSelectedRevisions] = useState<number[]>([]);
  const [operations, setOperations] = useState<CloudOperationsFile | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<{filename: string; count: number} | null>(null);

  const manifest = catalog.find(bank => bank.bank_id === bankId);

  useEffect(() => {
    let active = true;
    setQuestions([]);
    setLoadingBank(true);
    setError('');
    setDone(null);
    if (!manifest) {
      setLoadingBank(false);
      return;
    }
    loadBank(manifest).then(result => {
      if (!active) return;
      setQuestions(Array.from({length: result.bank.count}, (_, index) => result.bank.question(index)));
    }).catch(error => {
      if (active) setError(error instanceof Error ? error.message : String(error));
    }).finally(() => {
      if (active) setLoadingBank(false);
    });
    return () => {active = false;};
  }, [bankId, manifest]);

  useEffect(() => {
    if (format === 'package' && scope !== 'all') {
      setFormat('docx');
      setError('离线题库包只能整库导出，请选择“全部题目”或改用其他格式。');
    }
  }, [format, scope]);

  useEffect(() => {
    if (scope !== 'revision' || !manifest) {
      setRevisions([]);
      setSelectedRevisions([]);
      setOperations(null);
      setLoadingRevisions(false);
      return;
    }
    let active = true;
    setLoadingRevisions(true);
    setRevisions([]);
    setSelectedRevisions([]);
    setOperations(null);
    setError('');
    authed(token => request<unknown>(operationsFilePath(manifest), {token})).then(wrapper => {
      if (!active) return;
      const next = readOperationsFile(wrapper, manifest);
      setOperations(next);
      setRevisions([...next.revisions].sort((left, right) => right.revision - left.revision));
    }).catch(error => {
      if (active) setError(error instanceof Error ? error.message : String(error));
    }).finally(() => {
      if (active) setLoadingRevisions(false);
    });
    return () => {active = false;};
  }, [scope, manifest]);

  const range = useMemo(() => {
    const from = localIso(start.date, start.time);
    const through = localIso(end.date, end.time, true);
    return from && through && from <= through ? {start: from, end: through} : null;
  }, [start, end]);

  const rangeQuestions = useMemo(() => {
    if (!range) return [];
    return filterByRecordedRange(questions, range.start, range.end);
  }, [questions, range]);

  const revisionQuestions = useMemo(() => {
    if (!operations || !selectedRevisions.length || !questions.length) return [];
    return selectRevisionQuestions(operations, selectedRevisions, questions).questions as Question[];
  }, [operations, selectedRevisions, questions]);

  const revisionSummary = useMemo(() => operations ? revisionQuestionSummary(operations, selectedRevisions) : null, [operations, selectedRevisions]);

  const selectedQuestions = scope === 'all' ? questions : scope === 'range' ? rangeQuestions : revisionQuestions;

  const countLabel = loadingBank ? '正在读取题库…' : `${selectedQuestions.length.toLocaleString()} 题`;

  function chooseScope(next: ExportScope) {
    setScope(next);
    setError('');
    setDone(null);
  }

  function quickRange(days: number) {
    const today = dateValue(new Date());
    setStart({date: shiftDate(today, 1 - days), time: '00:00'});
    setEnd({date: today, time: '23:59'});
    chooseScope('range');
    setError('');
  }

  async function exportNow() {
    if (busy || !manifest) return;
    setError('');
    setDone(null);
    if (scope === 'range' && !range) {
      setError('请选择有效的开始和结束时间，且开始时间不能晚于结束时间。');
      return;
    }
    if (scope === 'revision' && !selectedRevisions.length) {
      setError('请至少选择一个修订版本。');
      return;
    }
    if (!selectedQuestions.length) {
      setError('当前范围没有可导出的题目。');
      return;
    }
    setBusy(true);
    try {
      const questionsToExport = selectedQuestions;
      let bytes: Uint8Array | null = null;
      let text: string | null = null;
      if (format === 'package') bytes = buildPackage(manifest, questionsToExport);
      else if (format === 'xlsx') bytes = buildXlsx(manifest.name, questionsToExport);
      else if (format === 'json') text = buildJson(questionsToExport);
      else if (format === 'jsonl') text = buildJsonl(questionsToExport);
      else bytes = buildDocx(manifest.name, questionsToExport, format);
      const filename = resultFileName(manifest.name, questionsToExport.length, format,
        scope === 'all' ? '全部导出' : scope === 'range' ? '部分导出' : `修订${selectedRevisions.join('-')}`);
      if ((format === 'json' || format === 'jsonl') && text !== null) downloadText(text, filename, format === 'json' ? 'application/json;charset=utf-8' : 'text/plain;charset=utf-8');
      else if (bytes) downloadBytes(bytes, filename, format.startsWith('docx') ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/zip');
      setDone({filename, count: questionsToExport.length});
    } catch (error) {
      setError(error instanceof ApiError || error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function exportAllJson() {
    if (!manifest || busy) return;
    setBusy(true); setError('');
    try {
      if (!questions.length) { setError('当前题库没有可导出的题目。'); return; }
      const filename = resultFileName(manifest.name, questions.length, 'json', '全量导出');
      downloadText(buildJson(questions), filename, 'application/json;charset=utf-8');
      setDone({filename, count: questions.length});
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function exportReviewJson() {
    if (!manifest || busy) return;
    setBusy(true); setError('');
    try {
      const review = questions.filter(question => question.status !== 'verified');
      if (!review.length) { setError('当前题库没有待审核题目。'); return; }
      const filename = resultFileName(manifest.name, review.length, 'json', '待审核');
      downloadText(buildJson(review), filename, 'application/json;charset=utf-8');
      setDone({filename, count: review.length});
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return <div className={`overlay export-overlay ${closing ? 'is-closing' : ''}`} role="presentation" onMouseDown={event => {
    if (event.target === event.currentTarget && !busy) onClose();
  }}>
    <section className="export-sheet" role="dialog" aria-modal="true" aria-label="导出题目">
      <header className="export-head">
        <div className="export-head-icon" aria-hidden="true"><FileText size={22}/></div>
        <div className="export-head-copy">
          <p className="eyebrow">导出题目</p>
          <h2>导出云端题库</h2>
          <p className="muted">只导出题目、选项、答案和解析。Word 打印格式需要当前账号的 Word 导出权限。</p>
        </div>
        <button className="icon-button" type="button" aria-label="关闭导出" disabled={busy} onClick={onClose}><X size={18}/></button>
      </header>

      <div className="export-body">
        <div className="export-selection">
          <label className="export-field">题库
            <span className="export-select-wrap">
              <select value={bankId} onChange={event => { setBankId(event.target.value); setDone(null); setError(''); }} disabled={busy}>
                {catalog.map(bank => <option key={bank.bank_id} value={bank.bank_id}>{bank.name} · {bank.question_count.toLocaleString()} 题</option>)}
              </select>
              <ChevronDown aria-hidden="true"/>
            </span>
          </label>

          <div className="export-field">
            <span>导出范围</span>
            <div className="export-scopes" role="group" aria-label="导出范围">
              {SCOPES.map(item => <button key={item.value} type="button" className={scope === item.value ? 'active' : ''} disabled={busy} onClick={() => chooseScope(item.value)}>{item.label}</button>)}
            </div>
          </div>
        </div>

        {scope === 'all' && <div className="export-summary">
          <strong>{loadingBank ? '—' : questions.length.toLocaleString()}<span>题</span></strong>
          <p>导出当前题库的全部正式题目</p>
        </div>}

        {scope === 'range' && <div className="export-range">
          <div className="export-range-toolbar"><span>按录入时间</span><div><button type="button" disabled={busy} onClick={() => quickRange(1)}>今天</button><button type="button" disabled={busy} onClick={() => quickRange(7)}>近 7 天</button><button type="button" disabled={busy} onClick={() => quickRange(30)}>近 30 天</button></div></div>
          <div className="export-date-fields">
            <DateTimePicker label="开始" value={start} disabled={busy} onChange={setStart}/>
            <ArrowRight className="export-range-arrow" aria-hidden="true"/>
            <DateTimePicker label="结束" value={end} disabled={busy} onChange={setEnd}/>
          </div>
          <div className="export-summary"><strong>{loadingBank ? '—' : rangeQuestions.length.toLocaleString()}<span>题</span></strong><p>当前时间范围内可导出题目；没有录入时间的题目不计入</p></div>
        </div>}

        {scope === 'revision' && <div className="export-revisions">
          {loadingRevisions ? <p className="export-note"><Loader2 size={16} className="spin"/>正在读取修订记录…</p> : revisions.length === 0 ? <p className="export-note">当前题库暂无可用修订记录。</p> : <>
            <div className="export-revision-list">
              {revisions.map(revision => {
                const changed = revision.changed_count ?? revision.added_count;
                const checked = selectedRevisions.includes(revision.revision);
                return <label key={revision.revision} className={`export-revision-row ${changed ? '' : 'unavailable'}`}>
                  <input type="checkbox" checked={checked} disabled={busy || !changed} onChange={event => {
                    const next = event.target.checked ? [...selectedRevisions, revision.revision] : selectedRevisions.filter(value => value !== revision.revision);
                    setSelectedRevisions(next);
                    // Recompute the exact exportable count from the cached revision set below.
                  }}/>
                  <span><b>修订 {revision.revision} · {revision.release_version_label || `v${revision.release_version}`}</b><small>{operationUploader(revision).real_name || operationUploader(revision).nickname || '系统'} · {new Date(revision.operated_at).toLocaleString()}</small></span>
                  <em>{changed} 题</em>
                </label>;
              })}
            </div>
            {revisionSummary && <div className="export-revision-summary"><strong>{revisionSummary.exportableCount.toLocaleString()} 题可导出</strong><span>涉及 {revisionSummary.touchedCount.toLocaleString()} 题，跳过已删除 {revisionSummary.skippedCount.toLocaleString()} 题</span></div>}
            <p className="export-note">同一道题跨多个修订只导出一次；已删除题目会跳过。</p>
          </>}
        </div>}

        <label className="export-field">文件格式
          <select value={format} onChange={event => { setFormat(event.target.value as ExportFormat); setDone(null); setError(''); }} disabled={busy}>
            {FORMATS.map(value => <option key={value} value={value} disabled={value === 'package' && scope !== 'all'}>{FORMAT_LABELS[value]}</option>)}
          </select>
        </label>

        {error && <p className="export-error" role="alert">{error}</p>}
        {done && <p className="export-done" role="status">已生成并开始下载：{done.filename}（{done.count} 题）</p>}
      </div>

      <footer className="export-footer">
        <span>{countLabel}</span>
        <div>
          <button type="button" disabled={busy} onClick={onClose}>取消</button>
          <button type="button" disabled={busy || loadingBank || !questions.length} onClick={() => void exportAllJson()}><Download size={16}/>导出全量 JSON</button>
          <button type="button" disabled={busy || loadingBank || !questions.length} onClick={() => void exportReviewJson()}><Download size={16}/>导出待审核 JSON</button>
          <button className="primary" type="button" disabled={busy || loadingBank || !selectedQuestions.length} onClick={() => void exportNow()}><Download size={16}/>{busy ? '正在生成…' : '导出并下载'}</button>
        </div>
      </footer>
    </section>
  </div>;
}
