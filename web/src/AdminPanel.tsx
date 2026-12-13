import {useEffect, useState} from 'react';
import {ArrowLeft, Check, Copy, KeyRound, RefreshCw, ShieldCheck} from 'lucide-react';
import type {CloudManifest} from '../../desktop/shared/sync';
import {ApiError, request} from './api';
import {authed, hasPermission, refreshAccess, type Access} from './session';

type Application = {
  id: string;
  auth_type: 'password';
  password_reset?: boolean;
  password_reset_required?: boolean;
  phone: string;
  real_name: string;
  nickname: string;
  identity_description: string;
  bank_ids: string[];
  permissions?: string[];
  created_at: string;
  status: string;
};

type Account = {
  id: string;
  phone: string;
  real_name: string;
  nickname: string;
  identity_description: string;
  grants: Record<string, string[]>;
  permissions?: string[];
  status: string;
  created_at: string;
  approved_at?: string | null;
  revoked_at?: string | null;
};

export function AdminPanel({closing = false, access, catalog, onClose, onChanged}: {
  closing?: boolean;
  access: Access | undefined;
  catalog: CloudManifest[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const [applications, setApplications] = useState<Application[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftBanks, setDraftBanks] = useState<string[]>([]);
  const [draftPermissions, setDraftPermissions] = useState<string[]>([]);

  const admin = !!access?.capabilities?.includes('maintainer:manage');

  function nameOf(id: string) {
    return catalog.find(bank => bank.bank_id === id)?.name
      || access?.banks.find(bank => bank.bank_id === id)?.name || id;
  }

  async function refresh() {
    if (!admin) return;
    const [apps, list] = await Promise.all([
      authed(token => request<{applications: Application[]}>('/v1/maintainer-applications', {token})),
      authed(token => request<{accounts: Account[]}>('/v1/maintainer-accounts', {token})),
    ]);
    setApplications(apps.applications);
    setAccounts(list.accounts);
  }

  useEffect(() => {
    let alive = true;
    setLoading(true);
    refresh().catch(error => {
      if (alive) setMessage(error instanceof Error ? error.message : String(error));
    }).finally(() => {
      if (alive) setLoading(false);
    });
    return () => {
      alive = false;
    };
    // Refresh is intentionally scoped to the authenticated admin opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [admin]);

  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await task();
      await refreshAccess();
      onChanged();
    } catch (error) {
      setMessage(error instanceof ApiError || error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function decide(application: Application, decision: 'approve' | 'reject') {
    await run(async () => {
      await authed(token => request(`/v1/maintainer-applications/${application.id}/decision`, {
        method: 'POST',
        token,
        body: {
          decision,
          ...(decision === 'approve' ? {
            grants: Object.fromEntries(application.bank_ids.map(id => [id, ['upload']])),
            permissions: application.permissions || [],
          } : {}),
          note: decision === 'approve' ? '网页权限管理批准' : '网页权限管理拒绝',
        },
      }));
      await refresh();
      setMessage(decision === 'approve' ? '已批准申请，权限立即生效。' : '已拒绝申请。');
    });
  }

  async function revoke(account: Account) {
    if (!window.confirm(`撤销 ${account.real_name}（${account.phone}）的全部题库权限？`)) return;
    await run(async () => {
      await authed(token => request(`/v1/maintainer-accounts/${account.id}/revoke`, {method: 'POST', token, body: {}}));
      await refresh();
      setMessage('账号已撤销。');
    });
  }

  async function issueReset(account: Account) {
    if (!window.confirm(`为 ${account.real_name}（${account.phone}）生成一次性密码重置码？这会清空其题库权限和登录会话。`)) return;
    await run(async () => {
      const result = await authed(token => request<{reset_token: string; expires_at: string}>(`/v1/maintainer-accounts/${account.id}/password-reset`, {method: 'POST', token, body: {}}));
      if (typeof result.reset_token !== 'string' || !result.reset_token) throw new Error('服务器没有返回重置码');
      setResetCode(result.reset_token);
      await refresh();
      setMessage(`重置码 24 小时内有效，请安全转交账号本人：`);
    });
  }

  function openPermissions(account: Account) {
    setEditingId(account.id);
    setDraftBanks(Object.keys(account.grants || {}).filter(id => (account.grants[id] || []).includes('upload')));
    setDraftPermissions((account.permissions || []).filter(permission => permission === 'export'));
    setResetCode('');
    setMessage('');
  }

  const editing = accounts.find(account => account.id === editingId) || null;
  const originalBanks = editing ? Object.keys(editing.grants || {}).filter(id => (editing.grants[id] || []).includes('upload')).sort() : [];
  const originalPermissions = editing ? (editing.permissions || []).filter(permission => permission === 'export').sort() : [];
  const changed = !!editing && (JSON.stringify([...draftBanks].sort()) !== JSON.stringify(originalBanks)
    || JSON.stringify([...draftPermissions].sort()) !== JSON.stringify(originalPermissions));

  async function savePermissions() {
    if (!editing || !changed) return;
    await run(async () => {
      await authed(token => request(`/v1/maintainer-accounts/${editing.id}/permissions`, {
        method: 'POST', token, body: {bank_ids: draftBanks, permissions: draftPermissions},
      }));
      await refresh();
      setEditingId(null);
      setMessage('权限已更新。');
    });
  }

  const approved = accounts.filter(account => account.status === 'approved' && !editingId);
  // Accounts with a live application already appear in the approval column.
  const pendingAccounts = accounts.filter(account => account.status !== 'approved'
    && account.status !== 'revoked' && account.status !== 'pending');

  return <div className={`overlay admin-overlay ${closing ? 'is-closing' : ''}`} role="presentation" onMouseDown={event => {
    if (event.target === event.currentTarget && !busy) onClose();
  }}>
    <section className="admin-sheet" role="dialog" aria-modal="true" aria-label="权限管理">
      <header className="admin-head">
        <div className="sheet-toolbar">
          <button className="sheet-exit" type="button" aria-label="退出权限管理" onClick={onClose} disabled={busy}><ArrowLeft size={17}/>退出</button>
          <button className="toolbar-action" type="button" disabled={busy || loading} onClick={() => void run(async () => { await refresh(); setMessage('列表已刷新。'); })}><RefreshCw size={16}/>刷新</button>
        </div>
        <div className="admin-heading">
          <p className="eyebrow"><ShieldCheck size={15}/> 权限管理</p>
          <h2>审批申请与分配题库权限</h2>
          <p className="muted">这里修改的权限与桌面端「云端登录与权限」中的维护者管理完全同源，立即对所有客户端生效。</p>
        </div>
      </header>

      {!admin ? <p className="admin-empty">当前账号没有维护者管理权限。</p> : editing ? <div className="admin-editor">
        <button className="text-button" type="button" disabled={busy} onClick={() => setEditingId(null)}>← 返回账号列表</button>
        <h3>{editing.real_name} · {editing.phone}</h3>
        <p className="muted">{editing.identity_description || '未填写身份说明'}</p>
        <fieldset className="admin-fieldset">
          <legend>题库维护权限</legend>
          {catalog.map(bank => <label key={bank.bank_id} className="check-row">
            <input type="checkbox" checked={draftBanks.includes(bank.bank_id)} disabled={busy} onChange={event => {
              const checked = event.target.checked;
              setDraftBanks(current => checked ? [...current, bank.bank_id] : current.filter(id => id !== bank.bank_id));
            }}/>
            <span>{bank.name}</span>
          </label>)}
        </fieldset>
        <fieldset className="admin-fieldset">
          <legend>全局权限</legend>
          <label className="check-row"><input type="checkbox" checked={draftPermissions.includes('export')} disabled={busy} onChange={event => {
            setDraftPermissions(current => event.target.checked ? [...new Set([...current, 'export'])] : current.filter(permission => permission !== 'export'));
          }}/><span>Word 导出（全部题库）</span></label>
          {hasPermission(access, 'maintainer:manage') && (editing.permissions || []).includes('maintainer:manage')
            ? <p className="muted">此账号已有维护者管理权限；网页端不能授予或移除该权限，仍由桌面最高权限管理。</p> : null}
        </fieldset>
        <div className="admin-editor-actions">
          <button type="button" disabled={busy} onClick={() => setEditingId(null)}>取消</button>
          <button className="primary" type="button" disabled={busy || !changed} onClick={() => void savePermissions()}>保存权限</button>
        </div>
      </div> : <>
        <div className="admin-columns">
          <section>
            <div className="admin-section-title"><h3>待审批申请</h3><span>{applications.length}</span></div>
            {loading ? <p className="muted">正在读取…</p> : applications.length === 0 ? <p className="admin-empty">暂无待审批申请。</p> : applications.map(application => <article className="admin-row" key={application.id}>
              <div>
                <b>{application.real_name} · {application.phone}</b>{application.nickname && <span className="admin-nickname">{application.nickname}</span>}
                <p><strong>申请：</strong>{application.bank_ids.map(nameOf).join('、') || '仅 Word 导出'}{application.permissions?.includes('export') ? `${application.bank_ids.length ? '、' : ''}Word 导出` : ''}</p>
                <p className="admin-identity">{application.identity_description}</p>
                <small>{new Date(application.created_at).toLocaleString()}{application.password_reset ? ' · 密码重置后重新申请' : ''}{application.password_reset_required ? ' · 尚未完成密码重置' : ''}</small>
              </div>
              <div className="admin-row-actions">
                <button className="primary" type="button" disabled={busy || !!application.password_reset_required} onClick={() => void decide(application, 'approve')}><Check size={15}/>批准</button>
                <button type="button" disabled={busy || !!application.password_reset_required} onClick={() => void decide(application, 'reject')}>拒绝</button>
              </div>
            </article>)}
          </section>

          <section>
            <div className="admin-section-title"><h3>已授权账号</h3><span>{approved.length}</span></div>
            {approved.length === 0 ? <p className="admin-empty">还没有已授权账号。</p> : approved.map(account => <article className="admin-row" key={account.id}>
              <div>
                <b>{account.real_name} · {account.phone}</b>{account.nickname && <span className="admin-nickname">{account.nickname}</span>}
                <p>{Object.keys(account.grants || {}).filter(id => (account.grants[id] || []).includes('upload')).map(nameOf).join('、') || '无题库权限'}{(account.permissions || []).includes('export') ? ' · Word 导出' : ''}</p>
              </div>
              <div className="admin-row-actions">
                <button type="button" disabled={busy} onClick={() => openPermissions(account)}>分配权限</button>
                <button type="button" disabled={busy} onClick={() => void issueReset(account)}><KeyRound size={15}/>重置密码</button>
                <button type="button" className="danger-text" disabled={busy} onClick={() => void revoke(account)}>撤销</button>
              </div>
            </article>)}
            {pendingAccounts.length > 0 && <>
              <div className="admin-section-title pending-title"><h3>待授权或已拒绝</h3><span>{pendingAccounts.length}</span></div>
              {pendingAccounts.map(account => <article className="admin-row muted-row" key={account.id}>
                <div>
                  <b>{account.real_name} · {account.phone}</b>{account.nickname && <span className="admin-nickname">{account.nickname}</span>}
                  <span>{account.status === 'password_reset_required' ? '等待用户重置密码' : account.status === 'rejected' ? '申请未通过' : '等待审批'}</span>
                </div>
                <div className="admin-row-actions">
                  <button type="button" disabled={busy} onClick={() => void issueReset(account)}><KeyRound size={15}/>重置密码</button>
                </div>
              </article>)}
            </>}
          </section>
        </div>
        {message && <p className="admin-message" role="status">{message}{resetCode && <>
          <code>{resetCode}</code>
          <button type="button" onClick={() => void navigator.clipboard?.writeText(resetCode).catch(() => {})}><Copy size={14}/>复制</button>
          <button type="button" onClick={() => { setResetCode(''); setMessage('重置码已隐藏；如需重新获取，请重新发放，旧码会失效。'); }}>隐藏</button>
        </>}</p>}
      </>}
    </section>
  </div>;
}
