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
  delete_requested: boolean;
};

export function ReviewPanel({bankId, question, pendingDelete = false, onReviewed}: {
  bankId: string;
  question: Question;
  pendingDelete?: boolean;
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

  async function removeQuestion() {
    if (disabled) return;
    if (!window.confirm('将本题加入待删除？点击“统一上传”后才会从云端题库移除。')) return;
    setBusy('delete');
    setError('');
    setMessage('');
    try {
      await invoke<number>('stage_review_delete', {
        bankId,
        questionId: question.question_id,
        note: note.trim() || null,
      });
      setUrl('');
      setTitle('');
      setNote('');
      setMessage('已加入待上传：删除本题');
      await onReviewed('已加入待上传：删除本题');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy('');
    }
  }

  async function cancelDelete() {
    if (disabled) return;
    setBusy('cancel-delete');
    setError('');
    setMessage('');
    try {
      await invoke('cancel_pending_delete', {bankId, questionId: question.question_id});
      setMessage('已取消删除');
      await onReviewed('已取消删除');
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
    {pendingDelete && <p className="review-delete-note">本题已加入待删除，统一上传后将从云端题库移除。</p>}
    <div className="review-delete-row">{pendingDelete
      ? <button type="button" disabled={disabled} onClick={() => void cancelDelete()}>{busy === 'cancel-delete' ? '正在取消…' : '取消删除'}</button>
      : <button type="button" className="review-delete" disabled={disabled} onClick={() => void removeQuestion()}>{busy === 'delete' ? '正在标记…' : '删除本题'}</button>}</div>
    {error && <p className="review-error" role="alert">{error}</p>}
    {message && <p className="review-message" role="status">{message}</p>}
  </section>;
}
