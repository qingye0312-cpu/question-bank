'use strict';
// Browser-only anti-scrape gate. A short proof-of-work challenge is exchanged
// for a signed, short-lived read token; question snapshots returned to the web
// client are encrypted with a key derived from that token. This raises the cost
// of bulk HTTP scraping and keeps the question payload out of plain network
// traces, while leaving the native desktop / Mini Program clients unchanged.
const crypto = require('node:crypto');
const {fail} = require('./common.cjs');

const FORMAT = 'qbank-web-cipher-1';
const CHALLENGE_TTL_MS = 120_000;
const READ_TTL_MS = 10 * 60_000;
const DIFFICULTY_BITS = 13;
const CHALLENGE_MAX = 4096;

function b64(value) {
  return Buffer.from(value).toString('base64url');
}
function unb64(value) {
  return Buffer.from(String(value || ''), 'base64url');
}
function digest(value) {
  return crypto.createHash('sha256').update(value).digest();
}
function hmac(secret, value) {
  return crypto.createHmac('sha256', secret).update(value).digest();
}
function sign(secret, payload) {
  const body = b64(JSON.stringify(payload));
  return `${body}.${b64(hmac(secret, body))}`;
}
function verify(secret, token) {
  if (typeof token !== 'string' || token.length > CHALLENGE_MAX) return null;
  const split = token.split('.');
  if (split.length !== 2 || !split[0] || !split[1]) return null;
  const expected = hmac(secret, split[0]);
  const actual = unb64(split[1]);
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return null;
  try {
    const payload = JSON.parse(unb64(split[0]).toString('utf8'));
    return payload && typeof payload === 'object' ? payload : null;
  } catch {
    return null;
  }
}
function leadingZeroBits(buffer) {
  let bits = 0;
  for (const byte of buffer) {
    if (byte === 0) {
      bits += 8;
      continue;
    }
    bits += Math.clz32(byte) - 24;
    break;
  }
  return bits;
}
function secretOf(config) {
  if (!config.sessionSecret) fail(503, 'SESSION_NOT_CONFIGURED', '云服务尚未配置网页会话密钥');
  return config.sessionSecret;
}

function challenge(secret, now = Date.now()) {
  const value = b64(crypto.randomBytes(18));
  const payload = {v: 1, kind: 'challenge', challenge: value, difficulty: DIFFICULTY_BITS, expires_at: now + CHALLENGE_TTL_MS};
  return {...payload, token: sign(secret, payload)};
}

function grant(secret, body, now = Date.now()) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'INVALID_GRANT', '网页验证参数无效');
  const {challenge: value, nonce, token} = body;
  if (typeof value !== 'string' || !value || value.length > 128) fail(400, 'INVALID_GRANT', '网页验证参数无效');
  if (typeof nonce !== 'string' || !/^\d{1,12}$/.test(nonce)) fail(400, 'INVALID_GRANT', '网页验证参数无效');
  const payload = verify(secret, token);
  if (!payload || payload.kind !== 'challenge' || payload.challenge !== value || payload.expires_at < now) {
    fail(403, 'CHALLENGE_EXPIRED', '网页验证已过期，请重新验证');
  }
  const bits = Number(payload.difficulty);
  if (!Number.isInteger(bits) || bits < 10 || bits > 20) fail(403, 'CHALLENGE_EXPIRED', '网页验证已过期，请重新验证');
  if (leadingZeroBits(digest(`${value}:${nonce}`)) < bits) fail(403, 'CHALLENGE_INVALID', '网页验证未完成');
  const read = {v: 1, kind: 'read', expires_at: now + READ_TTL_MS, nonce: b64(crypto.randomBytes(12))};
  return {token: sign(secret, read), expires_at: read.expires_at};
}

function readToken(secret, token, now = Date.now()) {
  const payload = verify(secret, token);
  if (!payload || payload.kind !== 'read' || payload.expires_at < now) {
    fail(403, 'WEB_GATE_REQUIRED', '网页读取凭证无效或已过期');
  }
  return payload;
}

function encrypt(secret, token, bankId, value) {
  const key = digest(`${FORMAT}:${token}`);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`${FORMAT}:${bankId}`));
  const plaintext = Buffer.from(JSON.stringify(value), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    format: FORMAT,
    iv: iv.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
  };
}

module.exports = {FORMAT, DIFFICULTY_BITS, CHALLENGE_TTL_MS, READ_TTL_MS, challenge, grant, readToken, encrypt, leadingZeroBits, sign, verify, secretOf};
