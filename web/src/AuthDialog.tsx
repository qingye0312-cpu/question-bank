import {useState, type FormEvent} from 'react';
import {KeyRound, X} from 'lucide-react';
import {passwordMeetsPolicy, maintainerPasswordRules} from '../../miniprogram/miniprogram/services/maintainer-password-policy';
import {registrationFields} from '../../miniprogram/miniprogram/services/maintainer-application';
import type {CloudManifest} from '../../desktop/shared/sync';
import {loginPassword, registerAccount, resetPassword} from './session';

type Mode = 'login' | 'register' | 'reset';

export function AuthDialog({open, closing = false, onClose, onDone, catalog}: {
  open: boolean;
  closing?: boolean;
  onClose: () => void;
  onDone: () => void;
  catalog: CloudManifest[];
}) {
  const [mode, setMode] = useState<Mode>('login');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [realName, setRealName] = useState('');
  const [nickname, setNickname] = useState('');
  const [identity, setIdentity] = useState('');
  const [selectedBanks, setSelectedBanks] = useState<string[]>([]);
  const [requestExport, setRequestExport] = useState(false);
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  if (!open) return null;

  function switchMode(next: Mode) {
    setMode(next);
    setMessage('');
  }

  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await task();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  function submitLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const secret = password;
    setPassword('');
    void run(async () => {
      await loginPassword(phone, secret);
      setMessage('登录成功。');
      onDone();
    });
  }

  function submitRegister(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedBanks.length && !requestExport) {
      setMessage('至少选择一个申请维护的题库，或勾选申请 Word 导出权限。');
      return;
    }
    void run(async () => {
      const fields = registrationFields({phone, realName, nickname, identity, password, passwordConfirm: confirm});
      await registerAccount({
        ...fields,
        bank_ids: selectedBanks,
        permissions: requestExport ? ['export'] : [],
      });
      setPassword('');
      setConfirm('');
      // A pending account may already sign in to watch its approval state.
      await loginPassword(fields.phone, fields.password);
      onDone();
    });
  }

  function submitReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!passwordMeetsPolicy(newPassword)) {
      setMessage('新密码需为 8–128 个字符，包含大写字母、小写字母和数字。');
      return;
    }
    void run(async () => {
      await resetPassword(phone, resetToken, newPassword);
      setNewPassword('');
      setResetToken('');
      setMode('login');
      setMessage('密码已重置。请使用新密码登录；题库权限需要管理员重新批准。');
    });
  }

  const passwordChecks = maintainerPasswordRules(password);
  const registrationReady = passwordMeetsPolicy(password) && password === confirm;

  return <div className={`overlay ${closing ? 'is-closing' : ''}`} role="presentation" onMouseDown={event => {
    if (event.target === event.currentTarget && !busy) onClose();
  }}>
    <section className="auth-sheet" role="dialog" aria-modal="true" aria-label="登录或注册题库账号">
      <button className="icon-button auth-close" type="button" aria-label="关闭" onClick={onClose} disabled={busy}><X size={18}/></button>
      <div className="auth-brand">
        <span className="brand-seal">题</span>
        <div><b>题库</b><small>网页版 · 与桌面端、小程序共用账号</small></div>
      </div>
      <div className="auth-tabs" role="tablist" aria-label="账号操作">
        <button type="button" role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'active' : ''} disabled={busy} onClick={() => switchMode('login')}>登录</button>
        <button type="button" role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'active' : ''} disabled={busy} onClick={() => switchMode('register')}>注册</button>
        <button type="button" role="tab" aria-selected={mode === 'reset'} className={mode === 'reset' ? 'active' : ''} disabled={busy} onClick={() => switchMode('reset')}>重置密码</button>
      </div>

      {mode === 'login' && <form className="auth-form" key="login" onSubmit={submitLogin}>
        <p className="auth-lead">搜题和看答案不需要登录。登录后可查看自己的题库权限、申请更多权限；有管理权限的账号可以在这里审批和分配权限。</p>
        <label>手机号<input required type="tel" inputMode="tel" autoComplete="tel" value={phone} disabled={busy} onChange={event => setPhone(event.target.value)} placeholder="中国大陆 11 位手机号"/></label>
        <label>密码<input required type="password" autoComplete="current-password" value={password} disabled={busy} onChange={event => setPassword(event.target.value)}/></label>
        <button className="primary wide" type="submit" disabled={busy || !phone || !password}>{busy ? '正在登录…' : '登录网页版'}</button>
        <p className="auth-footnote">网页登录使用独立会话，不会挤掉同一账号的桌面端或小程序登录。最高权限密钥仍只在桌面端使用；网页权限管理需要已获维护者管理权限的手机号账号。</p>
      </form>}

      {mode === 'register' && <form className="auth-form" key="register" onSubmit={submitRegister}>
        <p className="auth-lead">注册后用同一手机号登录桌面端、小程序和网页版。提交后需要管理员批准题库权限。</p>
        <label>手机号<input required type="tel" inputMode="tel" autoComplete="tel" value={phone} disabled={busy} onChange={event => setPhone(event.target.value)} placeholder="中国大陆 11 位手机号"/></label>
        <div className="auth-grid">
          <label>真实姓名<input required maxLength={40} autoComplete="name" value={realName} disabled={busy} onChange={event => setRealName(event.target.value)}/></label>
          <label>昵称<input required maxLength={80} value={nickname} disabled={busy} onChange={event => setNickname(event.target.value)} placeholder="用于记录上传者"/></label>
        </div>
        <label>身份说明<textarea required maxLength={500} rows={3} value={identity} disabled={busy} onChange={event => setIdentity(event.target.value)} placeholder="说明你与所申请题库的关系及维护用途"/></label>
        <fieldset className="auth-banks" disabled={busy}>
          <legend>申请维护的题库</legend>
          {catalog.length ? catalog.map(bank => <label key={bank.bank_id} className="check-row">
            <input type="checkbox" checked={selectedBanks.includes(bank.bank_id)} onChange={event => {
              const checked = event.target.checked;
              setSelectedBanks(current => checked ? [...current, bank.bank_id] : current.filter(id => id !== bank.bank_id));
            }}/>
            <span>{bank.name}</span>
          </label>) : <p className="muted">云端目录暂不可用，可以只申请 Word 导出权限。</p>}
        </fieldset>
        <label className="check-row"><input type="checkbox" checked={requestExport} disabled={busy} onChange={event => setRequestExport(event.target.checked)}/><span>申请 Word 导出权限（全部题库）</span></label>
        <label>设置密码<input required type="password" autoComplete="new-password" minLength={8} value={password} disabled={busy} onChange={event => setPassword(event.target.value)} placeholder="8–128 位，含大小写字母和数字"/>
          <span className="password-rules">{passwordChecks.map(rule => <small key={rule.key} className={rule.valid ? 'valid' : ''}>{rule.valid ? '✓' : '○'} {rule.label}</small>)}</span>
        </label>
        <label>确认密码<input required type="password" autoComplete="new-password" minLength={8} value={confirm} disabled={busy} onChange={event => setConfirm(event.target.value)}/>{confirm && <small className={confirm === password ? 'valid' : 'invalid'}>{confirm === password ? '✓ 密码一致' : '○ 两次密码不一致'}</small>}</label>
        <button className="primary wide" type="submit" disabled={busy || (!selectedBanks.length && !requestExport) || !registrationReady}>{busy ? '正在提交…' : '提交注册并登录'}</button>
      </form>}

      {mode === 'reset' && <form className="auth-form" key="reset" onSubmit={submitReset}>
        <p className="auth-lead">一次性重置码由管理员生成并转交。重置后原有题库权限会被清空，需要重新审批。</p>
        <label>手机号<input required type="tel" inputMode="tel" autoComplete="tel" value={phone} disabled={busy} onChange={event => setPhone(event.target.value)}/></label>
        <label>一次性重置码<input required autoComplete="one-time-code" value={resetToken} disabled={busy} onChange={event => setResetToken(event.target.value)}/><small>管理员发放，24 小时内有效</small></label>
        <label>新密码<input required type="password" autoComplete="new-password" minLength={8} value={newPassword} disabled={busy} onChange={event => setNewPassword(event.target.value)}/>
          <span className="password-rules">{maintainerPasswordRules(newPassword).map(rule => <small key={rule.key} className={rule.valid ? 'valid' : ''}>{rule.valid ? '✓' : '○'} {rule.label}</small>)}</span>
        </label>
        <button className="primary wide" type="submit" disabled={busy || !phone || !resetToken || !passwordMeetsPolicy(newPassword)}>{busy ? '正在重置…' : '重置密码'}</button>
      </form>}

      {message && <p className="auth-message" role="status">{message}</p>}
      <p className="auth-note"><KeyRound size={14}/> 密码在本机以 HTTPS 提交，网页不保存密码；只保存可撤销的登录续期凭证。</p>
    </section>
  </div>;
}
