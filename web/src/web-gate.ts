import type {CloudManifest} from '../../desktop/shared/sync';
import {ApiError, request} from './api';

const TOKEN_KEY = 'qbank-web-read-token-v1';
const FORMAT = 'qbank-web-cipher-1';
const encoder = new TextEncoder();
let memoryToken: {token: string; expiresAt: number} | undefined;

type Challenge = {challenge: string; difficulty: number; expires_at: number; token: string};
type Grant = {token: string; expires_at: number};
type Envelope = {format: string; iv: string; tag: string; ciphertext: string};

function storedToken(): {token: string; expiresAt: number} | undefined {
  if (memoryToken && memoryToken.expiresAt > Date.now() + 5_000) return memoryToken;
  try {
    const value = JSON.parse(sessionStorage.getItem(TOKEN_KEY) || 'null') as {token?: unknown; expiresAt?: unknown} | null;
    if (value && typeof value.token === 'string' && typeof value.expiresAt === 'number' && value.expiresAt > Date.now() + 5_000) {
      memoryToken = {token: value.token, expiresAt: value.expiresAt};
      return memoryToken;
    }
  } catch {
    // Private browsing can disable sessionStorage; keep the token in memory.
  }
  return undefined;
}

function storeToken(value: Grant): string {
  memoryToken = {token: value.token, expiresAt: value.expires_at};
  try {
    sessionStorage.setItem(TOKEN_KEY, JSON.stringify(memoryToken));
  } catch {
    // Ignore storage failures.
  }
  return value.token;
}

function clearToken(): void {
  memoryToken = undefined;
  try {
    sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // Ignore storage failures.
  }
}

function base64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

function leadingZeroBits(bytes: Uint8Array): number {
  let bits = 0;
  for (const byte of bytes) {
    if (byte === 0) {
      bits += 8;
      continue;
    }
    bits += Math.clz32(byte) - 24;
    break;
  }
  return bits;
}

async function solve(challenge: string, difficulty: number): Promise<string> {
  for (let nonce = 0; nonce < 10_000_000; nonce += 1) {
    const hash = await crypto.subtle.digest('SHA-256', encoder.encode(`${challenge}:${nonce}`));
    if (leadingZeroBits(new Uint8Array(hash)) >= difficulty) return String(nonce);
    if (nonce % 512 === 511) await new Promise(resolve => window.setTimeout(resolve, 0));
  }
  throw new Error('浏览器验证超时，请刷新页面重试');
}

async function obtainToken(force = false): Promise<string> {
  if (!force) {
    const cached = storedToken();
    if (cached) return cached.token;
  }
  if (!window.crypto?.subtle) throw new Error('当前浏览器不支持安全读取，请使用最新版浏览器');
  const challenge = await request<Challenge>('/v1/web/challenge', {timeoutMs: 15_000});
  if (!challenge.challenge || !Number.isInteger(challenge.difficulty) || !challenge.token) throw new Error('浏览器验证响应无效');
  const nonce = await solve(challenge.challenge, challenge.difficulty);
  const grant = await request<Grant>('/v1/web/grant', {
    method: 'POST',
    body: {challenge: challenge.challenge, nonce, token: challenge.token},
    timeoutMs: 15_000,
  });
  if (!grant.token || !Number.isFinite(grant.expires_at)) throw new Error('浏览器验证凭证无效');
  return storeToken(grant);
}

async function decrypt(envelope: Envelope, token: string, bankId: string): Promise<unknown> {
  if (envelope.format !== FORMAT || !envelope.iv || !envelope.tag || !envelope.ciphertext) throw new Error('加密题库响应无效');
  const keyBytes = await crypto.subtle.digest('SHA-256', encoder.encode(`${FORMAT}:${token}`));
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
  const iv = base64Url(envelope.iv);
  const ciphertext = base64Url(envelope.ciphertext);
  const tag = base64Url(envelope.tag);
  const payload = new Uint8Array(ciphertext.length + tag.length);
  payload.set(ciphertext);
  payload.set(tag, ciphertext.length);
  const plain = await crypto.subtle.decrypt({
    name: 'AES-GCM', iv: iv as unknown as BufferSource, tagLength: 128,
    additionalData: encoder.encode(`${FORMAT}:${bankId}`),
  }, key, payload as unknown as BufferSource);
  return JSON.parse(new TextDecoder().decode(plain));
}

/** Fetch a browser question snapshot through the proof-of-work gate and AES-GCM envelope. */
export async function fetchEncryptedQuestionFile(manifest: CloudManifest): Promise<unknown> {
  const path = `/v1/web/banks/${manifest.bank_id}/question-file`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = await obtainToken(attempt > 0);
    try {
      const envelope = await request<Envelope>(path, {
        headers: {'x-qbank-read-token': token},
        timeoutMs: 60_000,
      });
      return await decrypt(envelope, token, manifest.bank_id);
    } catch (error) {
      if (attempt === 0 && error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        clearToken();
        continue;
      }
      throw error;
    }
  }
  throw new Error('浏览器验证失败，请刷新页面重试');
}
