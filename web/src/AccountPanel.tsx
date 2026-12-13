import {useState, type FormEvent} from 'react';
import {ArrowLeft, ArrowRight, LogOut, ShieldCheck, UserRound} from 'lucide-react';
import type {CloudManifest} from '../../desktop/shared/sync';
import {ApiError, request} from './api';
import {authed, canManageMaintainers, hasPermission, logout, refreshAccess, type Access} from './session';

const statusLabels: Record<string, string> = {
  approved: '已授权',
  pending: '等待管理员审批',
  rejected: '申请未通过',
  revoked: '账号已撤销',
  password_reset_required: '等待重置密码',
};

export function AccountPanel({closing = false, access, catalog, onClose, onLogin, onAdmin, onChanged}: {
  closing?: boolean;
  access: Access | undefined;
  catalog: CloudManifest[];
  onClose: () => void;
  onLogin: () => void;
  onAdmin: () => void;
  onChanged: () => void;
}) {
  const [selectedBanks, setSelectedBanks] = useState<string[]>([]);
  const [requestExport, setRequestExport] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const grantedBankIds = access ? Object.keys(access.grants || {}).filter(id => (access.grants[id] || []).includes('upload')) : [];
  const pendingBankIds = access?.pending_bank_ids || [];
  const availableBanks = catalog.filter(bank => !grantedBankIds.includes(bank.bank_id) && !pendingBankIds.includes(bank.bank_id));
  const exportGranted = hasPermission(access, 'export');
  const exportPending = !!access?.pending_permissions?.includes('export');
  const canRequest = availableBanks.length > 0 || (!exportGranted && !exportPending);
  const admin = canManageMaintainers(access);

  function nameOf(id: string) {
    return catalog.find(bank => bank.bank_id === id)?.name || access?.banks.find(bank => bank.bank_id === id)?.name || id;
  }

  async function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!access || busy) return;
    if (!selectedBanks.length && !requestExport) {
      setMessage('至少选择一个题库或 Word 导出权限。');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      await authed(token => request('/v1/maintainer-applications', {
        method: 'POST',
        token,
        body: {bank_ids: selectedBanks, permissions: requestExport ? ['export'] : []},
      }));
      setSelectedBanks([]);
      setRequestExport(false);
      await refreshAccess();
      onChanged();
      setMessage('申请已提交，等待管理员审批。');
    } catch (error) {
      setMessage(error instanceof ApiError || error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    try {
      await logout();
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  return <div className={`overlay account-overlay ${closing ? 'is-closing' : ''}`} role="presentation" onMouseDown={event => {
    if (event.target === event.currentTarget && !busy) onClose();
  }}>
    <aside className="account-sheet" role="dialog" aria-modal="true" aria-label="账号与权限">
      <header className="account-head">
        <div className="sheet-toolbar">
          <button className="sheet-exit" type="button" aria-label="退出账号与权限" onClick={onClose} disabled={busy}><ArrowLeft size={17}/>退出</button>
        </div>
        <div className="account-heading">
          <p className="eyebrow">账号与权限</p>
          <h2>{access ? (access.real_name || access.nickname || '题库账号') : '尚未登录'}</h2>
        </div>
      </header>

      {!access ? <div className="account-body">
        <div className="account-empty">
          <UserRound size={38}/>
          <h3>登录后查看自己的权限</h3>
          <p>搜题、看答案不需要登录。登录用于申请题库维护或 Word 导出权限，并在有管理权限时审批其他人。</p>
          <button className="primary" type="button" onClick={() => { onClose(); onLogin(); }}>登录或注册</button>
        </div>
      </div> : <div className="account-body">
        <div className="identity-card">
          <div className="identity-main">
            <span className="avatar">{Array.from(access.real_name || access.nickname || '题')[0]}</span>
            <div>
              <b>{access.nickname || access.real_name}</b>
              <span>{access.phone || '手机号账号'}</span>
            </div>
          </div>
          <span className={`status-pill ${access.account_status}`}>{statusLabels[access.account_status] || access.account_status}</span>
        </div>

        <section className="account-section">
          <h3>已获权限</h3>
          <dl className="permission-list">
            <div><dt>题库维护</dt><dd>{grantedBankIds.length ? grantedBankIds.map(nameOf).join('、') : '暂无'}</dd></div>
            <div><dt>Word 导出</dt><dd>{exportGranted ? '全部题库' : exportPending ? '申请审批中' : '未获得'}</dd></div>
            <div><dt>维护者管理</dt><dd>{admin ? '可以审批与分配权限' : '未获得'}</dd></div>
          </dl>
          {admin && <button className="account-admin-link" type="button" onClick={onAdmin}><ShieldCheck size={17}/>打开权限管理<ArrowRight size={16}/></button>}
        </section>

        {access.pending_bank_ids?.length || access.pending_permissions?.length ? <section className="account-section notice-section">
          <h3>审批中的申请</h3>
          <p>{access.pending_bank_ids.map(nameOf).join('、')}{access.pending_permissions?.includes('export') ? `${access.pending_bank_ids.length ? '、' : ''}Word 导出` : ''}</p>
        </section> : null}

        {canRequest ? <section className="account-section">
          <h3>申请更多权限</h3>
          <p className="muted">管理员批准后，桌面端、小程序和网页版同时生效。</p>
          <form className="apply-form" onSubmit={apply}>
            {availableBanks.map(bank => <label key={bank.bank_id} className="check-row">
              <input type="checkbox" checked={selectedBanks.includes(bank.bank_id)} disabled={busy} onChange={event => {
                const checked = event.target.checked;
                setSelectedBanks(current => checked ? [...current, bank.bank_id] : current.filter(id => id !== bank.bank_id));
              }}/>
              <span>{bank.name}</span>
            </label>)}
            {!exportGranted && !exportPending && <label className="check-row"><input type="checkbox" checked={requestExport} disabled={busy} onChange={event => setRequestExport(event.target.checked)}/><span>Word 导出（全部题库）</span></label>}
            <button className="primary" type="submit" disabled={busy || (!selectedBanks.length && !requestExport)}>{busy ? '正在提交…' : '提交申请'}</button>
          </form>
        </section> : null}

        {message && <p className="account-message" role="status">{message}</p>}

        <button className="account-logout" type="button" disabled={busy} onClick={() => void signOut()}><LogOut size={16}/>退出登录</button>
        <p className="account-note">网页只保存可撤销的登录续期凭证；退出登录后立即失效。</p>
      </div>}
    </aside>
  </div>;
}
