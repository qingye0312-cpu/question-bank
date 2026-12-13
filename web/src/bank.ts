import {LocalBank, buildPostingsFromLines, type Question, type SearchIndex} from '../../miniprogram/miniprogram/core/search';
import {questionFilePath, readManifest, readQuestionFile, type CloudManifest} from '../../desktop/shared/sync';
import {request} from './api';

export type LoadedBank = {bank: LocalBank; manifest: CloudManifest};
export type LoadStage = 'download' | 'index' | 'cache';

const DB_NAME = 'qbank-web-v1';
const STORE = 'prepared-banks';

type PreparedRecord = {
  key: string;
  sha: string;
  lines: string[];
  postings: Record<string, string>;
};

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains(STORE)) open.result.createObjectStore(STORE, {keyPath: 'key'});
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

function readPrepared(key: string): Promise<PreparedRecord | undefined> {
  return new Promise((resolve, reject) => {
    const open = idb();
    open.then(db => {
      const transaction = db.transaction(STORE, 'readonly');
      const get = transaction.objectStore(STORE).get(key);
      get.onsuccess = () => resolve(get.result as PreparedRecord | undefined);
      get.onerror = () => reject(get.error);
      transaction.oncomplete = () => db.close();
    }, reject);
  });
}

function writePrepared(record: PreparedRecord): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = idb();
    open.then(db => {
      const transaction = db.transaction(STORE, 'readwrite');
      transaction.objectStore(STORE).put(record);
      transaction.oncomplete = () => {
        db.close();
        resolve();
      };
      transaction.onerror = () => {
        db.close();
        reject(transaction.error);
      };
      transaction.onabort = () => {
        db.close();
        reject(transaction.error);
      };
    }, reject);
  });
}

function cacheKey(manifest: CloudManifest) {
  return `${manifest.bank_id}:${manifest.question_file_sha256}`;
}

function preparedIndex(record: PreparedRecord): SearchIndex {
  return {
    schema_version: 'qbank-index-1',
    release_id: record.sha,
    question_count: record.lines.length,
    postings: record.postings,
  };
}

function validRecord(record: PreparedRecord | undefined, manifest: CloudManifest): record is PreparedRecord {
  return !!record
    && record.key === cacheKey(manifest)
    && record.sha === manifest.question_file_sha256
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
    let record: PreparedRecord | undefined;
    try {
      record = await readPrepared(key);
    } catch {
      // Private browsing can reject IndexedDB; the network path still works.
    }
    if (validRecord(record, manifest)) {
      const bank = new LocalBank(record.lines, preparedIndex(record));
      return {bank, manifest};
    }
    onStage('download');
    const wrapper = await request<unknown>(questionFilePath(manifest), {timeoutMs: 60_000});
    const file = readQuestionFile(wrapper, manifest);
    const lines = (file.questions || []).map(question => JSON.stringify(question));
    onStage('index');
    const postings = await buildPostingsFromLines(lines);
    const prepared: PreparedRecord = {key, sha: manifest.question_file_sha256, lines, postings};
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
