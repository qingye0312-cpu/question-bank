import {useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import type {Question} from './types';

type ReviewStatus = 'verified' | 'needs_review' | 'unreviewed';

export type PendingReview = {
  bank_id: string;
  question_id: string;
  question: Question;
  note: string;
  created_at: string;
  expected_base_revision: number;
};

export function ReviewPanel({bankId, question, onReviewed}: {
  bankId: string;
  question: Question;
  onReviewed: (message: string) => Promise<unknown> | unknown;
}) {
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const disabled = !!busy;

  async function submit(action: 'reference' | ReviewStatus) {
    if (disabled) return;
    const reference = url.trim();
    if (action === 'reference' && !reference) {
      setError('请先填写引用网页 URL');
      setMessage('');
      return;
    }
    const status = action === 'reference' ? question.status : action;
    setBusy(action);
    setError('');
    setMessage('');
    try {
      await invoke<number>('stage_review', {
        bankId,
        questionId: question.question_id,
        status,
        referenceUrl: reference || null,
        referenceTitle: title.trim() || null,
        note: note.trim() || null,
      });
      const text = action === 'verified' ? '已加入待上传：审核通过'
        : action === 'needs_review' ? '已加入待上传：此答案仅供参考'
        : action === 'reference' ? '已加入待上传：引用网页'
        : '已加入待上传';
      setUrl('');
      setTitle('');
      setNote('');
      setMessage(text);
      await onReviewed(text);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy('');
    }
  }

  return <section className="review-panel" aria-label="人工审题">
    <header>
      <b>人工审题</b>
      <span>仅最高权限账号可用</span>
    </header>
    <div className="review-fields">
      <label>引用网页 URL
        <input value={url} onChange={event => setUrl(event.target.value)} placeholder="https://..." disabled={disabled}/>
      </label>
      <label>引用名称（可选）
        <input value={title} onChange={event => setTitle(event.target.value)} placeholder="例如：官方开发指南" maxLength={120} disabled={disabled}/>
      </label>
      <label>审核备注（可选）
        <input value={note} onChange={event => setNote(event.target.value)} placeholder="会记录在版本历史中" maxLength={500} disabled={disabled}/>
      </label>
    </div>
    <div className="review-actions">
      <button type="button" disabled={disabled || !url.trim()} onClick={() => void submit('reference')}>
        {busy === 'reference' ? '正在保存…' : '添加引用网页'}
      </button>
      <button type="button" className="primary" disabled={disabled} onClick={() => void submit('verified')}>
        {busy === 'verified' ? '正在通过…' : '通过审核'}
      </button>
      <button type="button" disabled={disabled} onClick={() => void submit('needs_review')}>
        {busy === 'needs_review' ? '正在保存…' : '标为此答案仅供参考'}
      </button>
    </div>
    {error && <p className="review-error" role="alert">{error}</p>}
    {message && <p className="review-message" role="status">{message}</p>}
  </section>;
}
