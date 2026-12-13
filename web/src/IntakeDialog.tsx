import {useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertTriangle, ArrowLeft, Check, CheckCircle2, Copy, FilePlus2, Loader2, Lock, X,
} from 'lucide-react';
import type {CloudManifest} from '../../desktop/shared/sync';
import {MODEL_PROMPT} from '../../desktop/src/generated/client-assets';
import {parseModelReply, type IntakeQuestion, type ModelReply} from '../../desktop/shared/intake';
import {typeNames} from '../../miniprogram/miniprogram/core/search';
import {ApiError, request} from './api';
import {buildConfirmedUpload, type ConfirmedUpload} from './intake-upload';
import {authed, type Access} from './session';

type UploadBank = {bank_id: string; name: string};

type Receipt = {
  status: 'merged' | 'duplicate';
  added_count: number;
  duplicate_count: number;
  revision: number;
  release_version: number;
  release_version_label?: string;
  release_name?: string;
};

type UploadResult = {receipt: Receipt};
type Phase = 'edit' | 'uploading' | 'success' | 'error';
type Stage = 'wait' | 'send' | 'merge' | 'done';

type Uploaded = {
  receipt: Receipt;
  bank: UploadBank;
  question: IntakeQuestion;
  reply: ModelReply;
  duplicate: boolean;
};

type LockManagerLike = {
  request<T>(name: string, options: {mode: 'exclusive'}, callback: () => Promise<T>): Promise<T>;
};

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

export function IntakeDialog({access, catalog, currentBankId, onClose, onUploaded, onExclusiveChange}: {
  access: Access | undefined;
  catalog: CloudManifest[];
  currentBankId: string;
  onClose: () => void;
  onUploaded: () => void;
  onExclusiveChange: (exclusive: boolean) => void;
}) {
  const banks = useMemo<UploadBank[]>(() => {
    if (!access) return [];
    const canUploadAny = Array.isArray(access.capabilities) && access.capabilities.includes('maintainer:manage');
    if (canUploadAny) return catalog.map(bank => ({bank_id: bank.bank_id, name: bank.name}));
    return access.banks.map(bank => ({bank_id: bank.bank_id, name: bank.name}));
  }, [access, catalog]);

  const [bankId, setBankId] = useState(() => banks.some(bank => bank.bank_id === currentBankId)
    ? currentBankId : banks[0]?.bank_id || '');
  const [text, setText] = useState('');
  const [reply, setReply] = useState<ModelReply | null>(null);
  const [parsedFrom, setParsedFrom] = useState('');
  const [busy, setBusy] = useState<'parse' | ''>('');
  const [message, setMessage] = useState('');
  const [promptCopied, setPromptCopied] = useState(false);
  const [phase, setPhase] = useState<Phase>('edit');
  const [stage, setStage] = useState<Stage>('wait');
  const [pending, setPending] = useState<ConfirmedUpload | null>(null);
  const [uploaded, setUploaded] = useState<Uploaded | null>(null);
  const [uploadError, setUploadError] = useState('');
  const [retryable, setRetryable] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const uploading = useRef(false);

  const bank = banks.find(item => item.bank_id === bankId);

  useEffect(() => {
    if (phase !== 'uploading') return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [phase]);

  function validate(): ModelReply {
    return parseModelReply(text);
  }

  function parseOnly() {
    if (busy) return;
    setBusy('parse');
    setMessage('');
    try {
      const value = validate();
      setReply(value);
      setParsedFrom(text);
      setMessage('校验通过，请核对下方预览后再提交。');
    } catch (error) {
      setReply(null);
      setParsedFrom('');
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy('');
    }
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
    uploading.current = true;
    setUploadError('');
    setUploaded(null);
    setMessage('');
    let built = reuse || pending;
    if (!built) {
      try {
        built = buildConfirmedUpload(bank, text);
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
      // Do not flash the progress page when the service replies immediately.
      const remain = 700 - (Date.now() - started);
      if (remain > 0) await wait(remain);
      const receipt = result.receipt;
      if (!receipt || !['merged', 'duplicate'].includes(receipt.status)) {
        throw new Error('云端回执无效，请刷新题库确认结果');
      }
      setStage('done');
      const alreadyExists = receipt.status === 'duplicate' || receipt.added_count === 0;
      setUploaded({
        receipt,
        bank,
        question: built.question,
        reply: built.reply,
        duplicate: alreadyExists,
      });
      setPhase('success');
      onUploaded();
    } catch (error) {
      const api = error instanceof ApiError ? error : null;
      setUploadError(error instanceof Error ? error.message : String(error));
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
    setPending(null);
    setStage('wait');
    window.setTimeout(() => textarea.current?.focus(), 0);
  }

  function continueEditing() {
    onExclusiveChange(false);
    setPhase('edit');
    setText('');
    setReply(null);
    setParsedFrom('');
    setPending(null);
    setUploaded(null);
    setUploadError('');
    setMessage('');
    setStage('wait');
    window.setTimeout(() => textarea.current?.focus(), 0);
  }

  if (!access) {
    return <div className="overlay" role="presentation">
      <section className="intake-sheet" role="dialog" aria-modal="true" aria-label="录题">
        <header className="intake-head"><div><p className="eyebrow"><FilePlus2 size={15}/> 录题</p><h2>请先登录</h2></div><button className="icon-button" type="button" aria-label="关闭" onClick={onClose}><X size={18}/></button></header>
        <p className="intake-empty">网页录题需要登录具备该题库上传权限的账号。请先登录，或到桌面端使用最高权限账号。</p>
      </section>
    </div>;
  }

  if (phase !== 'edit') {
    return <UploadExperience
      phase={phase}
      stage={stage}
      pending={pending}
      uploaded={uploaded}
      bank={bank}
      error={uploadError}
      retryable={retryable}
      onRetry={() => void startUpload(pending || undefined)}
      onBack={backToEdit}
      onContinue={continueEditing}
      onFinish={finish}
    />;
  }

  return <div className="overlay" role="presentation" onMouseDown={event => {
    if (event.target === event.currentTarget && !busy) onClose();
  }}>
    <section className="intake-sheet" role="dialog" aria-modal="true" aria-label="粘贴大模型单题 JSON 录题">
      <header className="intake-head">
        <div>
          <p className="eyebrow"><FilePlus2 size={15}/> 录题 · 大模型单题</p>
          <h2>粘贴校验后提交到云端</h2>
          <p className="muted">复用桌面端同一套 `parseModelReply` 和标准题目校验；只接受保留模型来源的新题。</p>
        </div>
        <button className="icon-button" type="button" aria-label="关闭录题" disabled={!!busy} onClick={onClose}><X size={18}/></button>
      </header>

      {banks.length === 0 ? <p className="intake-empty">当前账号没有可上传的云端题库。请先在「账号与权限」中申请题库维护权限，并由管理员批准。</p> : <>
        <div className="intake-body">
          <label className="intake-bank">目标题库
            <select value={bankId} onChange={event => { setBankId(event.target.value); setMessage(''); }} disabled={!!busy}>
              {banks.map(item => <option key={item.bank_id} value={item.bank_id}>{item.name}</option>)}
            </select>
          </label>

          <div className="intake-json">
            <div className="intake-json-head">
              <span>模型返回的 JSON</span>
              <button className="intake-copy-prompt" type="button" disabled={!!busy} onClick={() => void copyPrompt()}>
                {promptCopied ? <Check size={14}/> : <Copy size={14}/>}{promptCopied ? '已复制提示词' : '复制提示词'}
              </button>
            </div>
            <textarea ref={textarea} value={text} onChange={event => {
              setText(event.target.value);
              setMessage('');
              if (parsedFrom !== event.target.value) setReply(null);
            }} rows={9} spellCheck={false} disabled={!!busy} placeholder={'粘贴单题 JSON，支持带 ```json 代码块。\n\n格式：format / type / stem / options / answer / answer_origin / explanation / model / warnings'}/>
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
  "model": {"name": "模型名", "version": "版本", "version_source": "user"},
  "warnings": []
}`}</pre>
          </details>

          {reply && <section className="intake-preview" aria-label="题目预览">
            <div className="intake-preview-head">
              <span className={`type-chip ${reply.type}`}>{typeNames[reply.type]}</span>
              <span>{reply.model.name} / {reply.model.version}</span>
            </div>
            <h3>{reply.stem}</h3>
            {reply.options.length > 0 && <ol>{reply.options.map(option => <li key={option.key} className={Array.isArray(reply.answer) && reply.answer.includes(option.key) ? 'correct' : ''}>{option.key}. {option.content}</li>)}</ol>}
            <p className="intake-answer">答案：{replyAnswer(reply)}</p>
            {reply.explanation && <p className="intake-explanation">{reply.explanation}</p>}
            {reply.warnings.length > 0 && <p className="intake-warning">模型提示：{reply.warnings.join('；')}</p>}
          </section>}

          <p className="intake-note">网页不保存草稿，提交后立即进入云端合并；请先用「校验内容」核对预览。上传权限与桌面端、小程序一致。</p>
        </div>

        <div className="intake-footer">
          <div className="intake-actions">
            <button type="button" disabled={!!busy || !text.trim() || !bank} onClick={parseOnly}>{busy === 'parse' ? '正在校验…' : '校验内容'}</button>
            <button className="primary" type="button" disabled={!!busy || !text.trim() || !bank} onClick={() => void startUpload()}>校验并提交</button>
          </div>
          {message && <p className="intake-message" role="status">{message}</p>}
        </div>
      </>}
    </section>
  </div>;
}

function UploadExperience({phase, stage, pending, uploaded, bank, error, retryable, onRetry, onBack, onContinue, onFinish}: {
  phase: Exclude<Phase, 'edit'>;
  stage: Stage;
  pending: ConfirmedUpload | null;
  uploaded: Uploaded | null;
  bank: UploadBank | undefined;
  error: string;
  retryable: boolean;
  onRetry: () => void;
  onBack: () => void;
  onContinue: () => void;
  onFinish: () => void;
}) {
  const activeIndex = stage === 'wait' ? 1 : stage === 'send' ? 2 : stage === 'merge' ? 3 : 4;
  const label = uploaded?.receipt.release_version_label || `v${uploaded?.receipt.release_version || ''}`;

  return <div className="upload-page" role="dialog" aria-modal="true" aria-label="独占上传题目">
    <div className="upload-shell">
      <header className="upload-brand">
        <span className="brand-seal">题</span>
        <div><b>题库</b><small>上传题目 · 独占页面</small></div>
        <span className="upload-lock"><Lock size={14}/>{phase === 'uploading' ? '上传中' : phase === 'success' ? '已完成' : '已停止'}</span>
      </header>

      {phase === 'uploading' && <>
        <div className="upload-spinner" aria-hidden="true"><Loader2 size={34} className="spin"/></div>
        <p className="upload-eyebrow">上传中</p>
        <h1>正在上传题目</h1>
        <p className="upload-lead">上传完成前请不要关闭、刷新或离开此页面。当前页面会独占上传通道。</p>

        <div className="upload-target">
          <span>目标题库</span>
          <b>{bank?.name || '未选择题库'}</b>
        </div>
        {pending && <div className="upload-question">
          <span>题目</span>
          <p>{pending.question.stem}</p>
          <small>{typeNames[pending.reply.type]} · 答案 {replyAnswer(pending.reply)}</small>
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
          ? '云端已有这道题，没有重复合并。'
          : '题目已合并到云端正式题库。'}</p>

        <dl className="upload-summary">
          <div><dt>题库</dt><dd>{uploaded.bank.name}</dd></div>
          <div><dt>结果</dt><dd>{uploaded.duplicate ? '已存在，未重复合并' : `新增 ${uploaded.receipt.added_count} 题`}</dd></div>
          <div><dt>正式版本</dt><dd>{label}</dd></div>
          <div><dt>题目状态</dt><dd>{uploaded.duplicate ? '沿用云端现有题目' : `${typeNames[uploaded.question.type]} · 待复核`}</dd></div>
        </dl>
        <div className="upload-question">
          <span>已上传题目</span>
          <p>{uploaded.question.stem}</p>
          <small>答案 {replyAnswer(uploaded.reply)}</small>
        </div>
        <div className="upload-actions">
          <button className="primary" type="button" onClick={onFinish}>完成并返回</button>
          <button type="button" onClick={onContinue}>继续录题</button>
        </div>
        <p className="upload-footnote">题目已经进入云端正式题库，其他客户端在下次同步或刷新后可见。</p>
      </>}

      {phase === 'error' && <>
        <div className="upload-result-icon error" aria-hidden="true"><AlertTriangle size={40}/></div>
        <p className="upload-eyebrow">上传结果</p>
        <h1>上传未完成</h1>
        <p className="upload-lead">{error || '上传请求未能完成，请重试。'}</p>
        <p className="upload-note">题目可能尚未写入云端；输入内容和已生成的批次仍保留，重试会复用同一批次，云端已保存时不会重复合并。</p>
        <div className="upload-actions">
          {retryable && <button className="primary" type="button" onClick={onRetry}>重试上传</button>}
          <button type="button" onClick={onBack}>返回修改</button>
          <button type="button" onClick={onFinish}>关闭</button>
        </div>
      </>}
    </div>
  </div>;
}
