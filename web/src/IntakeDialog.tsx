import {useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertTriangle, ArrowLeft, Check, CheckCircle2, Copy, FilePlus2, Loader2, Lock, Trash2, X,
} from 'lucide-react';
import type {CloudManifest} from '../../desktop/shared/sync';
import {MODEL_PROMPT} from '../../desktop/src/generated/client-assets';
import {
  findSimilarQuestion, identityKey, parseModelReply,
  type IntakeQuestion, type ModelReply, type SimilarQuestion, type SimilarityMatch,
} from '../../desktop/shared/intake';
import {typeNames} from '../../miniprogram/miniprogram/core/search';
import {ApiError, request} from './api';
import {loadBank} from './bank';
import {buildConfirmedUploadBatch, newId, type ConfirmedUpload} from './intake-upload';
import {authed, type Access} from './session';

type UploadBank = {bank_id: string; name: string};

type Receipt = {
  status: 'merged' | 'duplicate';
  added_count: number;
  duplicate_count: number;
  pending_count?: number;
  revision: number;
  release_version: number;
  release_version_label?: string;
  release_name?: string;
};

type UploadResult = {receipt: Receipt};
type UploadConflict = {index: number; question_id: string; external_id?: string; stem: string; uploaded_answer: string; formal_external_id?: string; formal_answer: string};
type Phase = 'edit' | 'uploading' | 'success' | 'error';
type Stage = 'wait' | 'send' | 'merge' | 'done';

type BatchItem = {id: string; text: string; reply: ModelReply; addedAt: string};
type DuplicateCandidate = SimilarQuestion & {
  question_id?: string; external_id?: string; origin: '题库' | '待上传批次'; index?: number;
};

type Uploaded = {
  receipt: Receipt;
  bank: UploadBank;
  questions: IntakeQuestion[];
  replies: ModelReply[];
  duplicate: boolean;
};

type LockManagerLike = {
  request<T>(name: string, options: {mode: 'exclusive'}, callback: () => Promise<T>): Promise<T>;
};

const BATCH_PREFIX = 'qbank-web-batch-v1:';
const MAX_BATCH = 1000;

const STAGES: {key: Stage | 'prepare'; label: string}[] = [
  {key: 'prepare', label: '校验并打包'},
  {key: 'wait', label: '获取上传通道'},
  {key: 'send', label: '提交到云端'},
  {key: 'merge', label: '云端合并'},
  {key: 'done', label: '完成'},
];

const nextPaint = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
const wait = (ms: number) => new Promise<void>(resolve => window.setTimeout(resolve, ms));

async function withUploadLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = (navigator as Navigator & {locks?: LockManagerLike}).locks;
  if (locks) return locks.request('qbank-upload-v1', {mode: 'exclusive'}, task);
  // Older browsers fall back to the server-side per-bank queue.
  return task();
}

function replyAnswer(reply: ModelReply): string {
  if (reply.type === 'programming') return '暂无标准答案';
  if (reply.answer === null) return '待核对';
  if (typeof reply.answer === 'boolean') return reply.answer ? '正确' : '错误';
  return reply.answer.join('、');
}

function batchKey(bankId: string): string {
  return `${BATCH_PREFIX}${bankId}`;
}

function readBatch(bankId: string): BatchItem[] {
  try {
    const raw = JSON.parse(localStorage.getItem(batchKey(bankId)) || '[]');
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const items: BatchItem[] = [];
    for (const value of raw.slice(0, MAX_BATCH)) {
      if (!value || typeof value.text !== 'string') continue;
      try {
        const reply = parseModelReply(value.text);
        const key = identityKey(reply);
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({
          id: typeof value.id === 'string' && value.id ? value.id : newId(),
          text: value.text,
          reply,
          addedAt: typeof value.addedAt === 'string' ? value.addedAt : new Date().toISOString(),
        });
      } catch {
        // Drop only the damaged item; the rest of the local batch remains.
      }
    }
    return items;
  } catch {
    return [];
  }
}

function writeBatch(bankId: string, items: BatchItem[]): boolean {
  try {
    localStorage.setItem(batchKey(bankId), JSON.stringify(items.map(item => ({
      id: item.id,
      text: item.text,
      addedAt: item.addedAt,
    }))));
    return true;
  } catch {
    return false;
  }
}

function findDuplicate(reply: ModelReply, batch: BatchItem[], bankQuestions: DuplicateCandidate[] | null): SimilarityMatch<DuplicateCandidate> | null {
  const pending: DuplicateCandidate[] = batch.map((item, index) => ({
    ...item.reply, origin: '待上传批次', index,
  }));
  const fromBank = bankQuestions ? findSimilarQuestion(reply, bankQuestions) : null;
  const fromBatch = findSimilarQuestion(reply, pending);
  if (!fromBank) return fromBatch;
  if (!fromBatch) return fromBank;
  return fromBank.similarity >= fromBatch.similarity ? fromBank : fromBatch;
}

function duplicateMessage(match: SimilarityMatch<DuplicateCandidate>): string {
  const item = match.item;
  const where = item.origin === '待上传批次'
    ? `待上传批次第 ${(item.index || 0) + 1} 题`
    : `题库已有题${item.external_id ? ` ${item.external_id}` : ''}`;
  const optionPercent = match.optionsComparable ? `，选项相似度 ${Math.round(match.optionSimilarity * 100)}%` : '';
  return `疑似重复：与${where}高度相似（题干相似度 ${Math.round(match.stemSimilarity * 100)}%${optionPercent}）。已阻止进入待上传；请修改或清除内容。`;
}

export function IntakeDialog({closing = false, access, catalog, currentBankId, onClose, onUploaded, onExclusiveChange, onOpenPendingReview}: {
  closing?: boolean;
  access: Access | undefined;
  catalog: CloudManifest[];
  currentBankId: string;
  onClose: () => void;
  onUploaded: () => void;
  onExclusiveChange: (exclusive: boolean) => void;
  onOpenPendingReview: () => void;
}) {
  const banks = useMemo<UploadBank[]>(() => {
    if (!access) return [];
    const canUploadAny = Array.isArray(access.capabilities) && access.capabilities.includes('maintainer:manage');
    if (canUploadAny) return catalog.map(bank => ({bank_id: bank.bank_id, name: bank.name}));
    return access.banks.map(bank => ({bank_id: bank.bank_id, name: bank.name}));
  }, [access, catalog]);

  const initialBankId = banks.some(bank => bank.bank_id === currentBankId) ? currentBankId : banks[0]?.bank_id || '';
  const [bankId, setBankId] = useState(initialBankId);
  const [batch, setBatch] = useState<BatchItem[]>(() => initialBankId ? readBatch(initialBankId) : []);
  const [text, setText] = useState('');
  const [reply, setReply] = useState<ModelReply | null>(null);
  const [parsedFrom, setParsedFrom] = useState('');
  const [busy, setBusy] = useState<'parse' | ''>('');
  const [message, setMessage] = useState(() => batch.length ? `已从本机恢复 ${batch.length} 题待上传批次。` : '');
  const [promptCopied, setPromptCopied] = useState(false);
  const [phase, setPhase] = useState<Phase>('edit');
  const [stage, setStage] = useState<Stage>('wait');
  const [pending, setPending] = useState<ConfirmedUpload | null>(null);
  const [uploaded, setUploaded] = useState<Uploaded | null>(null);
  const [uploadError, setUploadError] = useState('');
  const [retryable, setRetryable] = useState(false);
  const [conflicts, setConflicts] = useState<UploadConflict[]>([]);
  const [bankQuestions, setBankQuestions] = useState<DuplicateCandidate[] | null>(null);
  const [bankQuestionsError, setBankQuestionsError] = useState('');
  const textarea = useRef<HTMLTextAreaElement>(null);
  const uploading = useRef(false);

  const bank = banks.find(item => item.bank_id === bankId);

  useEffect(() => {
    let cancelled = false;
    setBankQuestions(null);
    setBankQuestionsError('');
    const manifest = catalog.find(item => item.bank_id === bankId);
    if (!manifest) {
      setBankQuestionsError('找不到目标题库，无法加载查重数据');
      return;
    }
    void loadBank(manifest).then(({bank: loadedBank}) => {
      if (cancelled) return;
      const questions: DuplicateCandidate[] = [];
      for (let index = 0; index < loadedBank.count; index += 1) {
        const question = loadedBank.question(index);
        questions.push({
          origin: '题库', question_id: question.question_id, external_id: question.external_id,
          type: question.type, stem: question.stem, options: question.options,
        });
      }
      setBankQuestions(questions);
    }).catch(error => {
      if (!cancelled) setBankQuestionsError(error instanceof Error ? error.message : String(error));
    });
    return () => { cancelled = true; };
  }, [bankId, catalog]);

  useEffect(() => {
    if (!banks.length || banks.some(item => item.bank_id === bankId)) return;
    const next = banks.some(item => item.bank_id === currentBankId) ? currentBankId : banks[0].bank_id;
    setBankId(next);
    setBatch(readBatch(next));
  }, [banks, bankId, currentBankId]);

  useEffect(() => {
    if (phase !== 'uploading') return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [phase]);

  const liveCheck = useMemo(() => {
    if (!text.trim()) return {reply: null as ModelReply | null, error: ''};
    try {
      return {reply: parseModelReply(text), error: ''};
    } catch (error) {
      return {reply: null as ModelReply | null, error: error instanceof Error ? error.message : String(error)};
    }
  }, [text]);
  const duplicate = useMemo(() => liveCheck.reply ? findDuplicate(liveCheck.reply, batch, bankQuestions) : null, [liveCheck.reply, batch, bankQuestions]);

  function focusEditor() {
    window.setTimeout(() => textarea.current?.focus(), 0);
  }

  function changeBank(next: string) {
    if (next === bankId) return;
    writeBatch(bankId, batch);
    setBankId(next);
    setBatch(readBatch(next));
    setText('');
    setReply(null);
    setParsedFrom('');
    setMessage('');
    setPending(null);
  }

  function clearContent() {
    if (busy) return;
    setText('');
    setReply(null);
    setParsedFrom('');
    setMessage('已清除当前粘贴内容。');
    focusEditor();
  }

  function parseOnly() {
    if (busy) return;
    setBusy('parse');
    setMessage('');
    try {
      const value = parseModelReply(text);
      setReply(value);
      setParsedFrom(text);
      const hit = findDuplicate(value, batch, bankQuestions);
      setMessage(hit
        ? duplicateMessage(hit)
        : bankQuestions === null
          ? (bankQuestionsError ? `校验通过，但题库查重数据加载失败：${bankQuestionsError}` : '校验通过，题库查重数据尚未加载完成，暂不能加入待上传。')
          : '校验通过，可以加入本地上传批次。');
    } catch (error) {
      setReply(null);
      setParsedFrom('');
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy('');
    }
  }

  function addToBatch() {
    if (busy || !bank) return;
    let value: ModelReply;
    try {
      value = parseModelReply(text);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
      return;
    }
    if (bankQuestions === null) {
      setMessage(bankQuestionsError
        ? `题库查重数据加载失败：${bankQuestionsError}。为避免漏检，暂不能加入待上传。`
        : '题库查重数据仍在加载，请稍候再试。');
      return;
    }
    const hit = findDuplicate(value, batch, bankQuestions);
    if (hit) {
      setMessage(duplicateMessage(hit));
      return;
    }
    if (batch.length >= MAX_BATCH) {
      setMessage(`单次最多 ${MAX_BATCH} 题，请先上传当前批次。`);
      return;
    }
    const next = [...batch, {id: newId(), text, reply: value, addedAt: new Date().toISOString()}];
    setBatch(next);
    const saved = writeBatch(bankId, next);
    setText('');
    setReply(null);
    setParsedFrom('');
    setMessage(saved
      ? `已加入批次，共 ${next.length} 题；可以继续粘贴下一题。`
      : `已加入当前批次，共 ${next.length} 题；本机存储空间不足，关闭页面后可能无法恢复。`);
    focusEditor();
  }

  function removeFromBatch(id: string) {
    const next = batch.filter(item => item.id !== id);
    setBatch(next);
    writeBatch(bankId, next);
    setMessage(next.length ? `批次剩余 ${next.length} 题。` : '批次已清空。');
  }

  function clearBatch() {
    if (!batch.length) return;
    if (!window.confirm(`清空当前题库的 ${batch.length} 题待上传批次？`)) return;
    setBatch([]);
    writeBatch(bankId, []);
    setMessage('批次已清空。');
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(MODEL_PROMPT);
      setPromptCopied(true);
      window.setTimeout(() => setPromptCopied(false), 1800);
    } catch {
      const area = document.createElement('textarea');
      area.value = MODEL_PROMPT;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      let copied = false;
      try {
        copied = document.execCommand('copy');
      } finally {
        area.remove();
      }
      if (copied) {
        setPromptCopied(true);
        window.setTimeout(() => setPromptCopied(false), 1800);
      } else {
        setMessage('浏览器未允许访问剪贴板；请展开「查看提示词」手动复制。');
      }
    }
  }

  async function startUpload(reuse?: ConfirmedUpload) {
    if (uploading.current || phase === 'uploading' || !bank) return;
    if (!reuse && !batch.length) {
      setMessage('请先把题目加入批次，再统一上传。');
      return;
    }
    uploading.current = true;
    setUploadError('');
    setUploaded(null);
    setConflicts([]);
    setMessage('');
    let built = reuse;
    if (!built) {
      try {
        built = buildConfirmedUploadBatch(bank, batch.map(item => item.text));
      } catch (error) {
        setMessage(error instanceof Error ? error.message : String(error));
        uploading.current = false;
        return;
      }
    }
    setPending(built);
    setStage('wait');
    setPhase('uploading');
    onExclusiveChange(true);
    const started = Date.now();
    try {
      const result = await withUploadLock(async () => {
        setStage('send');
        await nextPaint();
        setStage('merge');
        return authed(token => request<UploadResult>('/v1/uploads', {
          method: 'POST',
          token,
          body: built.body,
          timeoutMs: 60_000,
        }));
      });
      const remain = 700 - (Date.now() - started);
      if (remain > 0) await wait(remain);
      const receipt = result.receipt;
      if (!receipt || !['merged', 'duplicate'].includes(receipt.status)) {
        throw new Error('云端回执无效，请刷新题库确认结果');
      }
      setStage('done');
      const pendingCount = receipt.pending_count || 0;
      const alreadyExists = receipt.status === 'duplicate' || (receipt.added_count === 0 && pendingCount === 0);
      setUploaded({
        receipt,
        bank,
        questions: built.questions,
        replies: built.replies,
        duplicate: alreadyExists,
      });
      setPhase('success');
      setBatch([]);
      writeBatch(bankId, []);
      onUploaded();
    } catch (error) {
      const api = error instanceof ApiError ? error : null;
      setUploadError(error instanceof Error ? error.message : String(error));
      const details = api?.code === 'ANSWER_CONFLICT' && api.details && typeof api.details === 'object'
        ? (api.details as {conflicts?: unknown}).conflicts
        : undefined;
      setConflicts(Array.isArray(details) ? details.filter((item): item is UploadConflict => !!item && typeof item === 'object'
        && typeof (item as UploadConflict).index === 'number' && typeof (item as UploadConflict).stem === 'string') : []);
      setRetryable(!api || api.status === 0 || api.status >= 500 || api.status === 429
        || api.code === 'REVISION_CONFLICT' || api.code === 'MERGE_UNAVAILABLE');
      setPhase('error');
    } finally {
      uploading.current = false;
    }
  }

  function finish() {
    onExclusiveChange(false);
    onClose();
  }

  function backToEdit() {
    onExclusiveChange(false);
    setPhase('edit');
    setUploadError('');
    setConflicts([]);
    setPending(null);
    setStage('wait');
    focusEditor();
  }

  function removeConflicts() {
    if (!conflicts.length) return;
    const indices = new Set(conflicts.map(item => item.index));
    const ids = new Set(conflicts.map(item => item.question_id));
    const next = batch.filter((item, index) => !indices.has(index) && !ids.has(pending?.questions[index]?.question_id || ''));
    if (next.length === batch.length) {
      setMessage('没有找到可删除的冲突题，请返回批次手动移除。');
      return;
    }
    setBatch(next);
    writeBatch(bankId, next);
    onExclusiveChange(false);
    setPhase('edit');
    setConflicts([]);
    setPending(null);
    setUploadError('');
    setStage('wait');
    setMessage(`已删除 ${batch.length - next.length} 道冲突题，剩余 ${next.length} 题；可重新上传。`);
    focusEditor();
  }

  function continueEditing() {
    onExclusiveChange(false);
    setPhase('edit');
    setConflicts([]);
    setText('');
    setReply(null);
    setParsedFrom('');
    setPending(null);
    setUploaded(null);
    setUploadError('');
    setMessage('');
    setStage('wait');
    focusEditor();
  }

  if (!access) {
    return <div className={`overlay ${closing ? 'is-closing' : ''}`} role="presentation">
      <section className="intake-sheet" role="dialog" aria-modal="true" aria-label="录题">
        <header className="intake-head"><div><p className="eyebrow"><FilePlus2 size={15}/> 录题</p><h2>请先登录</h2></div><button className="icon-button" type="button" aria-label="关闭" onClick={onClose}><X size={18}/></button></header>
        <p className="intake-empty">网页录题需要登录具备该题库上传权限的账号。请先登录，或到桌面端使用最高权限账号。</p>
      </section>
    </div>;
  }

  if (phase !== 'edit') {
    return <UploadExperience
      closing={closing}
      phase={phase}
      stage={stage}
      pending={pending}
      uploaded={uploaded}
      bank={bank}
      error={uploadError}
      conflicts={conflicts}
      retryable={retryable}
      onRemoveConflicts={removeConflicts}
      onRetry={() => void startUpload(pending || undefined)}
      onBack={backToEdit}
      onContinue={continueEditing}
      onFinish={finish}
      onOpenPendingReview={onOpenPendingReview}
    />;
  }

  return <div className={`overlay ${closing ? 'is-closing' : ''}`} role="presentation" onMouseDown={event => {
    if (event.target === event.currentTarget && !busy) onClose();
  }}>
    <section className="intake-sheet" role="dialog" aria-modal="true" aria-label="粘贴大模型单题 JSON 录题">
      <header className="intake-head">
        <div>
          <p className="eyebrow"><FilePlus2 size={15}/> 录题 · 大模型单题</p>
          <h2>加入批次后统一上传</h2>
          <p className="muted">逐题粘贴、校验并加入本机批次，最后一次性提交。复用桌面端 `parseModelReply` 和标准题目校验。</p>
        </div>
        <button className="icon-button" type="button" aria-label="关闭录题" disabled={!!busy} onClick={onClose}><X size={18}/></button>
      </header>

      {banks.length === 0 ? <p className="intake-empty">当前账号没有可上传的云端题库。请先在「账号与权限」中申请题库维护权限，并由管理员批准。</p> : <>
        <div className="intake-body">
          <label className="intake-bank">目标题库
            <select value={bankId} onChange={event => changeBank(event.target.value)} disabled={!!busy}>
              {banks.map(item => <option key={item.bank_id} value={item.bank_id}>{item.name}</option>)}
            </select>
          </label>

          <div className="intake-json">
            <div className="intake-json-head">
              <span>模型返回的 JSON</span>
              <div className="intake-json-actions">
                <button className="intake-clear-content" type="button" disabled={!!busy || !text} onClick={clearContent}>清除内容</button>
                <button className="intake-copy-prompt" type="button" disabled={!!busy} onClick={() => void copyPrompt()}>
                  {promptCopied ? <Check size={14}/> : <Copy size={14}/>}{promptCopied ? '已复制提示词' : '复制提示词'}
                </button>
              </div>
            </div>
            <textarea ref={textarea} value={text} onChange={event => {
              setText(event.target.value);
              setMessage('');
              if (parsedFrom !== event.target.value) setReply(null);
            }} rows={8} spellCheck={false} disabled={!!busy} placeholder={'粘贴单题 JSON，支持带 ```json 代码块。\n\n格式：format / type / stem / options / answer / answer_origin / explanation / source_url / model / warnings'}/>
            {liveCheck.error && text.trim() && (text.trim().endsWith('}') || text.trim().endsWith('```')) && <p className="intake-json-error" role="alert">{liveCheck.error}</p>}
            {duplicate && <div className="intake-duplicate-warning" role="alert">
              <AlertTriangle size={16}/>
              <div><b>检测到高度相似题目，已阻止进入待上传</b><p>{duplicateMessage(duplicate)} 匹配：{duplicate.item.stem.slice(0, 90)}</p></div>
              <button type="button" className="text-button" onClick={clearContent}>清除内容</button>
            </div>}
            {!bankQuestions && !bankQuestionsError && <p className="intake-note">正在加载目标题库的查重数据…</p>}
            {bankQuestionsError && <p className="intake-json-error" role="alert">题库查重数据加载失败：{bankQuestionsError}。为避免漏检，暂不能加入待上传。</p>}
          </div>

          <details className="intake-format">
            <summary>查看提示词（发给大模型）</summary>
            <pre className="intake-prompt-text">{MODEL_PROMPT}</pre>
          </details>

          <details className="intake-format">
            <summary>查看最小示例</summary>
            <pre>{`{
  "format": "qbank-photo-question-1",
  "type": "single",
  "stem": "题干",
  "options": [
    {"key": "A", "content": "选项 A"},
    {"key": "B", "content": "选项 B"}
  ],
  "answer": ["A"],
  "answer_origin": "inferred",
  "explanation": "解析",
  "source_url": "https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/arkts-state",
  "model": {"name": "模型名", "version": "版本", "version_source": "user"},
  "warnings": []
}`}</pre>
          </details>

          {reply && <section className="intake-preview" aria-label="当前题目预览">
            <div className="intake-preview-head">
              <span className={`type-chip ${reply.type}`}>{typeNames[reply.type]}</span>
              <span>{reply.model.name} / {reply.model.version}</span>
            </div>
            <h3>{reply.stem}</h3>
            {reply.options.length > 0 && <ol>{reply.options.map(option => <li key={option.key} className={Array.isArray(reply.answer) && reply.answer.includes(option.key) ? 'correct' : ''}>{option.key}. {option.content}</li>)}</ol>}
            <p className="intake-answer">答案：{replyAnswer(reply)}</p>
            {reply.explanation && <p className="intake-explanation">{reply.explanation}</p>}
            {reply.source_url && <p className="intake-source-link">审核依据：<a href={reply.source_url} target="_blank" rel="noreferrer noopener">{reply.source_url}</a></p>}
            {reply.warnings.length > 0 && <p className="intake-warning">模型提示：{reply.warnings.join('；')}</p>}
          </section>}

          {batch.length > 0 && <section className="intake-batch" aria-label="待上传题目批次">
            <div className="intake-batch-head">
              <div><h3>待上传批次</h3><span>{batch.length} 题</span></div>
              <button type="button" className="text-button" onClick={clearBatch}>清空</button>
            </div>
            <ol className="intake-batch-list">
              {batch.map((item, index) => <li key={item.id}>
                <span className="intake-batch-index">{String(index + 1).padStart(2, '0')}</span>
                <div className="intake-batch-main">
                  <div><span className={`type-chip ${item.reply.type}`}>{typeNames[item.reply.type]}</span><span className="intake-batch-answer">答案 {replyAnswer(item.reply)}</span></div>
                  <p>{item.reply.stem}</p>
                </div>
                <button type="button" className="intake-batch-remove" aria-label={`移除第 ${index + 1} 题`} title="从批次移除" onClick={() => removeFromBatch(item.id)}><Trash2 size={15}/></button>
              </li>)}
            </ol>
          </section>}

          <p className="intake-note">批次保存在本机浏览器，按题库分开保存；关闭页面后再次打开仍可继续。全部上传只发送一次云端请求。</p>
        </div>

        <div className="intake-footer">
          <div className="intake-actions intake-actions-three">
            <button type="button" disabled={!!busy || !text.trim() || !bank} onClick={parseOnly}>{busy === 'parse' ? '正在校验…' : '校验内容'}</button>
            <button type="button" disabled={!!busy || !text.trim() || !bank || !!duplicate || bankQuestions === null} onClick={addToBatch}>加入批次</button>
            <button className="primary" type="button" disabled={!!busy || !batch.length || !bank} onClick={() => void startUpload()}>全部上传（{batch.length} 题）</button>
          </div>
          {message && <p className={`intake-message ${/^(已加入批次|已从本机恢复|校验通过|批次剩余|批次已清空)/.test(message) ? 'success' : ''}`} role="status">{message}</p>}
        </div>
      </>}
    </section>
  </div>;
}

function UploadExperience({closing = false, phase, stage, pending, uploaded, bank, error, conflicts, retryable, onRemoveConflicts, onRetry, onBack, onContinue, onFinish, onOpenPendingReview}: {
  closing?: boolean;
  phase: Exclude<Phase, 'edit'>;
  stage: Stage;
  pending: ConfirmedUpload | null;
  uploaded: Uploaded | null;
  bank: UploadBank | undefined;
  error: string;
  conflicts: UploadConflict[];
  retryable: boolean;
  onRemoveConflicts: () => void;
  onRetry: () => void;
  onBack: () => void;
  onContinue: () => void;
  onFinish: () => void;
  onOpenPendingReview: () => void;
}) {
  const activeIndex = stage === 'wait' ? 1 : stage === 'send' ? 2 : stage === 'merge' ? 3 : 4;
  const label = uploaded?.receipt.release_version_label || `v${uploaded?.receipt.release_version || ''}`;
  const count = pending?.questions.length || uploaded?.questions.length || 0;
  const added = uploaded?.receipt.added_count || 0;
  const skipped = uploaded?.receipt.duplicate_count || 0;

  return <div className={`upload-page ${closing ? 'is-closing' : ''}`} role="dialog" aria-modal="true" aria-label="独占上传题目">
    <div className="upload-shell">
      <header className="upload-brand">
        <span className="brand-seal">题</span>
        <div><b>题库</b><small>上传题目 · 独占页面</small></div>
        <span className="upload-lock"><Lock size={14}/>{phase === 'uploading' ? '上传中' : phase === 'success' ? '已完成' : '已停止'}</span>
      </header>

      {phase === 'uploading' && <>
        <div className="upload-spinner" aria-hidden="true"><Loader2 size={34} className="spin"/></div>
        <p className="upload-eyebrow">上传中</p>
        <h1>正在上传 {count} 道题</h1>
        <p className="upload-lead">上传完成前请不要关闭、刷新或离开此页面。当前页面会独占上传通道。</p>

        <div className="upload-target">
          <span>目标题库</span>
          <b>{bank?.name || '未选择题库'}</b>
        </div>
        {pending && <div className="upload-question">
          <span>本批次 {pending.questions.length} 题</span>
          <p>{pending.questions[0]?.stem}</p>
          <small>{typeNames[pending.replies[0]?.type]} · 首题答案 {replyAnswer(pending.replies[0])}{pending.questions.length > 1 ? ` · 另有 ${pending.questions.length - 1} 题` : ''}</small>
        </div>}

        <ol className="upload-steps" aria-label="上传进度">
          {STAGES.map((item, index) => {
            const state = index < activeIndex ? 'done' : index === activeIndex ? 'active' : 'pending';
            return <li key={item.key} className={`upload-step ${state}`}>
              <span className="upload-step-mark">{state === 'done' ? <Check size={14}/> : index + 1}</span>
              <span>{item.label}</span>
            </li>;
          })}
        </ol>
        <div className="upload-progress" aria-hidden="true"><i style={{width: `${Math.min(100, (activeIndex / (STAGES.length - 1)) * 100)}%`}}/></div>
        <p className="upload-warning" role="status">正在独占上传，请保持此页面打开。</p>
      </>}

      {phase === 'success' && uploaded && <>
        <div className="upload-result-icon" aria-hidden="true"><CheckCircle2 size={44}/></div>
        <p className="upload-eyebrow">上传结果</p>
        <h1>上传完成</h1>
        <p className="upload-lead">{uploaded.duplicate
          ? '本批次题目云端均已有，没有重复合并。'
          : `本批次 ${uploaded.questions.length} 题已提交，云端完成处理${(uploaded.receipt.pending_count || 0) > 0 ? `，${uploaded.receipt.pending_count} 题进入待审核` : ''}。`}</p>

        <dl className="upload-summary">
          <div><dt>题库</dt><dd>{uploaded.bank.name}</dd></div>
          <div><dt>本批次</dt><dd>{uploaded.questions.length} 题</dd></div>
          <div><dt>结果</dt><dd>{uploaded.duplicate ? '已存在，未重复合并' : `新增 ${added} 题${skipped ? ` · 跳过 ${skipped} 题重复` : ''}${(uploaded.receipt.pending_count || 0) > 0 ? ` · 待审核 ${uploaded.receipt.pending_count} 题` : ''}`}</dd></div>
          <div><dt>正式版本</dt><dd>{label}</dd></div>
        </dl>
        <div className="upload-question">
          <span>已上传题目</span>
          <ul className="upload-question-list">
            {uploaded.questions.slice(0, 8).map((question, index) => <li key={question.question_id}>
              <span className={`type-chip ${question.type}`}>{typeNames[question.type]}</span>
              <span>{question.stem}</span>
            </li>)}
          </ul>
          {uploaded.questions.length > 8 && <small>另有 {uploaded.questions.length - 8} 题已合并。</small>}
        </div>
        {(uploaded.receipt.pending_count || 0) > 0 && <div className="upload-pending-callout">
          <b>{uploaded.receipt.pending_count} 题进入待审核</b>
          <p>这些题与正式题库的答案不同，题库继续显示原答案，审核选择后才会更新。</p>
        </div>}
        <div className="upload-actions">
          {(uploaded.receipt.pending_count || 0) > 0 && <button className="primary" type="button" onClick={onOpenPendingReview}>去审核（{uploaded.receipt.pending_count}）</button>}
          <button className={(uploaded.receipt.pending_count || 0) > 0 ? '' : 'primary'} type="button" onClick={onFinish}>完成并返回</button>
          <button type="button" onClick={onContinue}>继续录题</button>
        </div>
        <p className="upload-footnote">题目已经进入云端正式题库，其他客户端在下次同步或刷新后可见。</p>
      </>}

      {phase === 'error' && <>
        <div className="upload-result-icon error" aria-hidden="true"><AlertTriangle size={40}/></div>
        <p className="upload-eyebrow">上传结果</p>
        <h1>上传未完成</h1>
        <p className="upload-lead">{conflicts.length ? `发现 ${conflicts.length} 道答案冲突，整批未合并。` : (error || '上传请求未能完成，请重试。')}</p>
        <p className="upload-note">题目可能尚未写入云端；本机批次和输入内容仍保留，重试会复用同一批次，云端已保存时不会重复合并。</p>
        {conflicts.length > 0 && <div className="upload-conflicts">
          <h2>需要删除的冲突题</h2>
          <ul>
            {conflicts.map(item => <li key={`${item.index}-${item.question_id}`}>
              <div><b>{item.formal_external_id || item.external_id || '冲突题'}</b><p>{item.stem}</p></div>
              <small>本批答案：{item.uploaded_answer} · 正式答案：{item.formal_answer}</small>
            </li>)}
          </ul>
          <p>删除后其余题可以重新上传；不会自动覆盖正式答案。</p>
        </div>}
        <div className="upload-actions">
          {conflicts.length > 0
            ? <button className="primary" type="button" onClick={onRemoveConflicts}><Trash2 size={16}/>删除这 {conflicts.length} 道冲突题</button>
            : retryable && <button className="primary" type="button" onClick={onRetry}>重试上传</button>}
          <button type="button" onClick={onBack}>返回批次</button>
          <button type="button" onClick={onFinish}>关闭</button>
        </div>
      </>}
    </div>
  </div>;
}
