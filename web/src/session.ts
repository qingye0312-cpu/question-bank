import {ApiError, request} from './api';

export type BankAccess = {bank_id: string; name: string};

export type Access = {
  openid: string;
  auth_type: 'key' | 'password' | '';
  phone: string;
  real_name: string;
  nickname: string;
  account_status: string;
  banks: BankAccess[];
  permissions: string[];
  pending_permissions: string[];
  pending_bank_ids: string[];
  grants: Record<string, string[]>;
  capabilities: string[];
  uploads_enabled: boolean;
};

type LoginResponse = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  openid: string;
  phone: string;
  status: string;
  banks: BankAccess[];
  permissions: string[];
};

type CurrentSession = {
  token: string;
  refreshToken: string;
  expiresAt: number;
  access: Access;
};

const REFRESH_PREFIX = 'qbank-web-refresh-v1:';
const listeners = new Set<() => void>();
let session: CurrentSession | undefined;
let renewing: Promise<Access> | undefined;

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeAccess(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function currentAccess(): Access | undefined {
  return session?.access;
}

function refreshKey() {
  return REFRESH_PREFIX + window.location.origin;
}

function readRefreshToken(): string {
  try {
    return localStorage.getItem(refreshKey()) || '';
  } catch {
    return '';
  }
}

function saveRefreshToken(token: string) {
  try {
    localStorage.setItem(refreshKey(), token);
  } catch {
    // A blocked storage area only shortens the session to the current tab.
  }
}

function removeRefreshToken() {
  try {
    localStorage.removeItem(refreshKey());
  } catch {
    // Nothing else is stored locally.
  }
}

function clearSession() {
  session = undefined;
  renewing = undefined;
  removeRefreshToken();
  emit();
}

function validToken(token: unknown): token is string {
  return typeof token === 'string' && /^v1\.[\w-]+\.[\w-]+$/.test(token);
}

async function loadAccess(token: string): Promise<Access> {
  return request<Access>('/v1/me', {token});
}

async function acceptLogin(result: LoginResponse): Promise<Access> {
  if (!validToken(result.access_token) || typeof result.refresh_token !== 'string'
    || !Number.isInteger(result.expires_in) || result.expires_in < 1 || result.expires_in > 900) {
    throw new ApiError('登录响应无效，请重新登录', 401, 'SESSION_INVALID');
  }
  const access = await loadAccess(result.access_token);
  saveRefreshToken(result.refresh_token);
  session = {
    token: result.access_token,
    refreshToken: result.refresh_token,
    expiresAt: Date.now() + result.expires_in * 1000,
    access,
  };
  emit();
  return access;
}

export async function loginPassword(phone: string, password: string): Promise<Access> {
  const result = await request<LoginResponse>('/v1/auth/password-login', {
    method: 'POST',
    body: {phone, password, client: 'web'},
  });
  return acceptLogin(result);
}

export async function registerAccount(fields: {
  phone: string;
  real_name: string;
  nickname: string;
  identity_description: string;
  password: string;
  bank_ids: string[];
  permissions: string[];
}): Promise<void> {
  await request('/v1/auth/register', {method: 'POST', body: fields});
}

export async function resetPassword(phone: string, resetToken: string, password: string): Promise<void> {
  await request('/v1/auth/password-reset', {
    method: 'POST',
    body: {phone: phone.trim(), reset_token: resetToken.trim(), password},
  });
}

async function renew(): Promise<Access> {
  if (renewing) return renewing;
  const refreshToken = session?.refreshToken || readRefreshToken();
  if (!refreshToken) throw new ApiError('请先使用手机号和密码登录', 401, 'SIGNED_OUT');
  renewing = (async () => {
    let result: LoginResponse;
    try {
      result = await request<LoginResponse>('/v1/auth/refresh', {method: 'POST', body: {refresh_token: refreshToken}});
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.code === 'MAINTAINER_REVOKED')) clearSession();
      throw error;
    }
    if (!validToken(result.access_token)) {
      clearSession();
      throw new ApiError('登录已失效，请重新登录', 401, 'SESSION_INVALID');
    }
    const access = await loadAccess(result.access_token);
    const token = result.refresh_token || refreshToken;
    saveRefreshToken(token);
    session = {
      token: result.access_token,
      refreshToken: token,
      expiresAt: Date.now() + result.expires_in * 1000,
      access,
    };
    emit();
    return access;
  })().finally(() => {
    renewing = undefined;
  });
  return renewing;
}

/** Restore a persisted login on page load. Failure is silent: guests can search. */
export async function restoreSession(): Promise<Access | undefined> {
  const refreshToken = readRefreshToken();
  if (!refreshToken) {
    emit();
    return undefined;
  }
  session = {token: '', refreshToken, expiresAt: 0, access: undefined as unknown as Access};
  try {
    return await renew();
  } catch {
    clearSession();
    return undefined;
  }
}

export async function refreshAccess(): Promise<Access | undefined> {
  if (!session) return undefined;
  const access = await loadAccess(session.token);
  session.access = access;
  emit();
  return access;
}

/** Authenticated call that renews the short-lived access token when needed. */
export async function authed<T>(call: (token: string) => Promise<T>): Promise<T> {
  if (!session) throw new ApiError('请先使用手机号和密码登录', 401, 'SIGNED_OUT');
  if (session.expiresAt < Date.now() + 20_000) await renew();
  const active = session;
  if (!active) throw new ApiError('登录已失效，请重新登录', 401, 'SIGNED_OUT');
  try {
    return await call(active.token);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.code === 'MAINTAINER_REVOKED')) clearSession();
    throw error;
  }
}

export async function logout(): Promise<void> {
  const token = session?.refreshToken || readRefreshToken();
  try {
    if (token) await request('/v1/auth/logout', {method: 'POST', body: {refresh_token: token}});
  } finally {
    clearSession();
  }
}

export function hasPermission(access: Access | undefined, permission: string): boolean {
  return !!access && Array.isArray(access.permissions) && access.permissions.includes(permission);
}

export function canManageMaintainers(access: Access | undefined): boolean {
  return !!access && Array.isArray(access.capabilities) && access.capabilities.includes('maintainer:manage');
}
