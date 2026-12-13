import {useMemo, useState} from 'react';
import {Check, CheckCircle2, Copy, FilePlus2, X} from 'lucide-react';
import type {CloudManifest} from '../../desktop/shared/sync';
import {parseModelReply, type ModelReply} from '../../desktop/shared/intake';
import {MODEL_PROMPT} from '../../desktop/src/generated/client-assets';
import {typeNames} from '../../miniprogram/miniprogram/core/search';
import {ApiError, request} from './api';
import {buildConfirmedUpload} from './intake-upload';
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

function replyAnswer(reply: ModelReply): string {
  if (reply.type === 'programming') return '暂无标准答案';
  if (reply.answer === null) return '待核对';
  if (typeof reply.answer === 'boolean') return reply.answer ? '正确' : '错误';
  return reply.answer.join('、');
}

export function IntakeDialog({access, catalog, currentBankId, onClose, onUploaded}: {
  access: Access | undefined;
  catalog: CloudManifest[];
  currentBankId: string;
  onClose: () => void;
  onUploaded: () => void;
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
  const [busy, setBusy] = useState<'parse' | 'upload' | ''>('');
  const [message, setMessage] = useState('');
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [promptCopied, setPromptCopied] = useState(false);

  const bank = banks.find(item => item.bank_id === bankId);

  function validate(): ModelReply {
    const value = parseModelReply(text);
    // parseModelReply is the desktop gate. The generated upload question is
    // checked again with the same standard-question validator before sending.
    return value;
  }

  function parseOnly() {
    if (busy) return;
    setBusy('parse');
    setMessage('');
    setReceipt(null);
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
      // Safari may deny the Clipboard API in embedded webviews. Fall back to
      // the selection copy command, still triggered by the user's click.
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

  async function upload() {
    if (busy || !bank) return;
    setBusy('upload');
    setMessage('');
    setReceipt(null);
    try {
      if (!access) throw new Error('请先登录有上传权限的账号');
      const value = parsedFrom === text && reply ? reply : validate();
      if (parsedFrom !== text) {
        setReply(value);
        setParsedFrom(text);
      }
      const built = buildConfirmedUpload(bank, text);
      const result = await authed(token => request<UploadResult>('/v1/uploads', {
        method: 'POST',
        token,
        body: built.body,
        timeoutMs: 60_000,
      }));
      const next = result.receipt;
      if (!next || !['merged', 'duplicate'].includes(next.status)) throw new Error('云端回执无效，请刷新题库确认结果');
      setReceipt(next);
      setMessage(next.status === 'duplicate'
        ? '云端已有相同内容，未重复合并。'
        : `已合并到「${bank.name}」：新增 ${next.added_count} 题，正式版本 ${next.release_version_label || `v${next.release_version}`}。`);
      onUploaded();
    } catch (error) {
      setMessage(error instanceof ApiError || error instanceof Error ? error.message : String(error));
    } finally {
      setBusy('');
    }
  }

  if (!access) {
    return <div className="overlay" role="presentation">
      <section className="intake-sheet" role="dialog" aria-modal="true" aria-label="录题">
        <header className="intake-head"><div><p className="eyebrow"><FilePlus2 size={15}/> 录题</p><h2>请先登录</h2></div><button className="icon-button" type="button" aria-label="关闭" onClick={onClose}><X size={18}/></button></header>
        <p className="intake-empty">网页录题需要登录具备该题库上传权限的账号。请先登录，或到桌面端使用最高权限账号。</p>
      </section>
    </div>;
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
          <select value={bankId} onChange={event => { setBankId(event.target.value); setReceipt(null); setMessage(''); }} disabled={!!busy}>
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
          <textarea value={text} onChange={event => { setText(event.target.value); setReceipt(null); setMessage(''); if (parsedFrom !== event.target.value) setReply(null); }} rows={9} spellCheck={false} disabled={!!busy} placeholder={'粘贴单题 JSON，支持带 ```json 代码块。\n\n格式：format / type / stem / options / answer / answer_origin / explanation / model / warnings'}/>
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
          <button className="primary" type="button" disabled={!!busy || !text.trim() || !bank} onClick={() => void upload()}>{busy === 'upload' ? '正在提交…' : '校验并提交'}</button>
        </div>
        {message && <p className={`intake-message ${receipt || message.startsWith('校验通过') ? 'success' : ''}`} role="status">{receipt && <CheckCircle2 size={15}/>}{message}</p>}
        {receipt && <button type="button" className="intake-done" onClick={onClose}>完成</button>}
        </div>
      </>}
    </section>
  </div>;
}
