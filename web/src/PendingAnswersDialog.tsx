import {useEffect, useState} from 'react';
import {Check, Loader2, RefreshCw, X} from 'lucide-react';
import {ApiError, request} from './api';
import {authed} from './session';

export type PendingAnswer = {
  id: string;
  formal_question_id: string;
  formal_external_id?: string;
  uploaded_question_id: string;
  uploaded_external_id?: string;
  stem: string;
  uploaded_answer: string;
  formal_answer: string;
  submitted_at?: string;
  batch_id?: string;
};

type PendingResponse = {revision: number; pending_answers: PendingAnswer[]};

export function PendingAnswersDialog({closing = false, banks, currentBankId, onClose, onResolved}: {
  closing?: boolean;
  banks: {bank_id: string; name: string}[];
  currentBankId: string;
  onClose: () => void;
  onResolved: (bankId: string) => void;
}) {
  const [bankId, setBankId] = useState(() => banks.some(bank => bank.bank_id === currentBankId) ? currentBankId : banks[0]?.bank_id || '');
  const [pending, setPending] = useState<PendingAnswer[]>([]);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function load(id = bankId, quiet = false) {
    if (!id) return;
    if (!quiet) setLoading(true);
    setError('');
    try {
      const result = await authed(token => request<PendingResponse>(`/v1/banks/${id}/pending-answers`, {token}));
      setPending(result.pending_answers || []);
      setRevision(result.revision);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (!quiet) setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bankId]);

  async function decide(item: PendingAnswer, choice: 'upload' | 'original') {
    if (busy) return;
    setBusy(item.id);
    setError('');
    setMessage('');
    try {
      await authed(token => request<{pending_count: number; revised_count: number}>(`/v1/banks/${bankId}/pending-answers/resolve`, {
        method: 'POST',
        token,
        body: {base_revision: revision, decisions: [{id: item.id, choice}]},
      }));
      setMessage(choice === 'upload' ? '已采用上传答案，正式题答案已更新。' : '已保留正式答案。');
      onResolved(bankId);
      await load(bankId, true);
    } catch (caught) {
      const messageText = caught instanceof Error ? caught.message : String(caught);
      setError(messageText);
      if (caught instanceof ApiError && (caught.status === 409 || caught.code === 'PENDING_NOT_FOUND')) await load(bankId, true);
    } finally {
      setBusy('');
    }
  }

  const bank = banks.find(item => item.bank_id === bankId);

  return <div className={`overlay pending-overlay ${closing ? 'is-closing' : ''}`} role="presentation" onMouseDown={event => {
    if (event.target === event.currentTarget && !busy) onClose();
  }}>
    <section className="pending-sheet" role="dialog" aria-modal="true" aria-label="待审核答案">
      <header className="pending-head">
        <div>
          <p className="eyebrow">待审核</p>
          <h2>答案不一致题目</h2>
          <p className="muted">上传答案与正式题库不同。正式题库在审核前继续显示原答案；选择后立即更新。</p>
        </div>
        <button className="icon-button" type="button" aria-label="关闭待审核" disabled={!!busy} onClick={onClose}><X size={18}/></button>
      </header>
      <div className="pending-body">
        <div className="pending-toolbar">
          <label>题库
            <select value={bankId} onChange={event => {setBankId(event.target.value); setMessage(''); setError('');}} disabled={!!busy || loading}>
              {banks.map(item => <option key={item.bank_id} value={item.bank_id}>{item.name}</option>)}
            </select>
          </label>
          <button type="button" className="pending-refresh" disabled={loading || !!busy} onClick={() => void load()}><RefreshCw size={15} className={loading ? 'spin' : ''}/>刷新</button>
        </div>
        {error && <p className="pending-error" role="alert">{error}</p>}
        {message && <p className="pending-success" role="status"><Check size={15}/>{message}</p>}
        {loading ? <p className="pending-empty"><Loader2 size={18} className="spin"/>正在读取待审核答案…</p>
          : pending.length === 0 ? <p className="pending-empty">当前题库没有待审核答案。</p>
          : <div className="pending-list">
            <p className="pending-summary">{bank?.name || '当前题库'} · {pending.length} 题待审核 · 正式版本修订 {revision}</p>
            {pending.map(item => <article className="pending-item" key={item.id}>
              <div className="pending-item-head"><b>{item.formal_external_id || item.uploaded_external_id || '答案冲突'}</b><span>{item.stem}</span></div>
              <div className="pending-compare">
                <div><span>正式答案</span><strong>{item.formal_answer}</strong></div>
                <i>对比</i>
                <div><span>上传答案</span><strong>{item.uploaded_answer}</strong></div>
              </div>
              <div className="pending-actions">
                <button type="button" disabled={!!busy} onClick={() => void decide(item, 'original')}>保留正式答案</button>
                <button type="button" className="primary" disabled={!!busy} onClick={() => void decide(item, 'upload')}>
                  {busy === item.id ? <Loader2 size={15} className="spin"/> : null}采用上传答案
                </button>
              </div>
            </article>)}
          </div>}
      </div>
      <footer className="pending-foot">
        <span>审核前正式题库不变</span>
        <button type="button" onClick={onClose} disabled={!!busy}>关闭</button>
      </footer>
    </section>
  </div>;
}
