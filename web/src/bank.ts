import {LocalBank, buildPostingsFromLines, type Question, type SearchIndex} from '../../miniprogram/miniprogram/core/search';
import {readManifest, readQuestionFile, type CloudManifest} from '../../desktop/shared/sync';
import {request} from './api';
import {fetchEncryptedQuestionFile} from './web-gate';

export type LoadedBank = {bank: LocalBank; manifest: CloudManifest};
export type LoadStage = 'verify' | 'download' | 'index' | 'cache';

type PreparedPayload = {lines: string[]; postings: Record<string, string>};
type PreparedRecord = {key: string; sha: string; iv: string; ciphertext: string};
type StoredKey = {id: string; key: CryptoKey};

const DB_NAME = 'qbank-web-v2';
const STORE = 'prepared-banks';
const KEY_STORE = 'cache-keys';
const CACHE_FORMAT = 'qbank-web-cache-v1';
const encoder = new TextEncoder();

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // Remove the pre-encryption cache so old plaintext question lines do not
    // survive next to the protected cache.
    try { indexedDB.deleteDatabase('qbank-web-v1'); } catch { /* best effort */ }
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains(STORE)) open.result.createObjectStore(STORE, {keyPath: 'key'});
      if (!open.result.objectStoreNames.contains(KEY_STORE)) open.result.createObjectStore(KEY_STORE, {keyPath: 'id'});
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

function readRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function readCacheKey(db: IDBDatabase): Promise<CryptoKey | undefined> {
  const stored = await readRequest(db.transaction(KEY_STORE, 'readonly').objectStore(KEY_STORE).get('cache') as IDBRequest<StoredKey | undefined>);
  return stored?.key;
}

async function cacheKeyForWrite(db: IDBDatabase): Promise<CryptoKey> {
  const existing = await readCacheKey(db);
  if (existing) return existing;
  if (!crypto.subtle) throw new Error('当前浏览器不支持加密缓存');
  const key = await crypto.subtle.generateKey({name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt']);
  await readRequest(db.transaction(KEY_STORE, 'readwrite').objectStore(KEY_STORE).put({id: 'cache', key}));
  return key;
}

async function readPrepared(key: string): Promise<PreparedPayload | undefined> {
  const db = await idb();
  try {
    const record = await readRequest(db.transaction(STORE, 'readonly').objectStore(STORE).get(key) as IDBRequest<PreparedRecord | undefined>);
    if (!record || record.key !== key || typeof record.sha !== 'string' || typeof record.iv !== 'string' || typeof record.ciphertext !== 'string') return undefined;
    const cacheKey = await readCacheKey(db);
    if (!cacheKey) return undefined;
    const plain = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: base64ToBytes(record.iv) as unknown as BufferSource,
      additionalData: encoder.encode(`${CACHE_FORMAT}:${record.key}`),
    }, cacheKey, base64ToBytes(record.ciphertext) as unknown as BufferSource);
    const payload = JSON.parse(new TextDecoder().decode(plain)) as PreparedPayload;
    if (!payload || !Array.isArray(payload.lines) || !payload.postings || typeof payload.postings !== 'object') return undefined;
    return {lines: payload.lines, postings: payload.postings};
  } finally {
    db.close();
  }
}

async function writePrepared(record: {key: string; sha: string; lines: string[]; postings: Record<string, string>}): Promise<void> {
  if (!crypto.subtle) throw new Error('当前浏览器不支持加密缓存');
  const db = await idb();
  try {
    const cacheKey = await cacheKeyForWrite(db);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const payload = encoder.encode(JSON.stringify({lines: record.lines, postings: record.postings}));
    const ciphertext = await crypto.subtle.encrypt({
      name: 'AES-GCM', iv: iv as unknown as BufferSource,
      additionalData: encoder.encode(`${CACHE_FORMAT}:${record.key}`),
    }, cacheKey, payload);
    const value: PreparedRecord = {
      key: record.key, sha: record.sha, iv: bytesToBase64(iv), ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
    };
    await readRequest(db.transaction(STORE, 'readwrite').objectStore(STORE).put(value));
  } finally {
    db.close();
  }
}

function cacheKey(manifest: CloudManifest) {
  return `${manifest.bank_id}:${manifest.question_file_sha256}`;
}

function preparedIndex(record: {sha: string; lines: string[]; postings: Record<string, string>}): SearchIndex {
  return {
    schema_version: 'qbank-index-1',
    release_id: record.sha,
    question_count: record.lines.length,
    postings: record.postings,
  };
}

function validRecord(record: PreparedPayload | undefined, manifest: CloudManifest): record is PreparedPayload {
  return !!record
    && Array.isArray(record.lines)
    && record.lines.length === manifest.question_count
    && record.lines.every(line => typeof line === 'string' && line.length > 0)
    && !!record.postings
    && typeof record.postings === 'object';
}

const loaded = new Map<string, Promise<LoadedBank>>();

/** Fetch and validate one public bank snapshot, reusing a prepared local index. */
export function loadBank(manifest: CloudManifest, onStage: (stage: LoadStage) => void = () => {}): Promise<LoadedBank> {
  const key = cacheKey(manifest);
  const existing = loaded.get(key);
  if (existing) return existing;
  const task = (async () => {
    onStage('cache');
    let record: PreparedPayload | undefined;
    try {
      record = await readPrepared(key);
    } catch {
      // Private browsing can reject IndexedDB; the network path still works.
    }
    if (validRecord(record, manifest)) {
      const bank = new LocalBank(record.lines, preparedIndex({sha: manifest.question_file_sha256, ...record}));
      return {bank, manifest};
    }
    onStage('verify');
    const wrapper = await fetchEncryptedQuestionFile(manifest);
    onStage('download');
    const file = readQuestionFile(wrapper, manifest);
    const lines = (file.questions || []).map(question => JSON.stringify(question));
    onStage('index');
    const postings = await buildPostingsFromLines(lines);
    const prepared = {key, sha: manifest.question_file_sha256, lines, postings};
    try {
      await writePrepared(prepared);
    } catch {
      // Storage quota must not block reading; this just rebuilds next visit.
    }
    return {bank: new LocalBank(lines, preparedIndex(prepared)), manifest};
  })().catch(error => {
    loaded.delete(key);
    throw error;
  });
  loaded.set(key, task);
  return task;
}

export async function fetchCatalog(): Promise<CloudManifest[]> {
  const result = await request<{banks: unknown[]}>('/v1/catalog');
  if (!Array.isArray(result.banks) || result.banks.length > 100) throw new Error('云端目录无效');
  const catalog = result.banks.map(readManifest);
  if (new Set(catalog.map(item => item.bank_id)).size !== catalog.length) throw new Error('云端目录含重复题库');
  return catalog;
}

export type {Question};
