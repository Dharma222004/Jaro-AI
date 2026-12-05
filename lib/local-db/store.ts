'use client';

import type { MemoryCandidate, MemoryRecordData, MemoryType, RetrievedMemory } from '@/types/memory';
import type { StrategySignalRecord, TradeJournalRecord } from '@/types/journal';
import type { ResearchReport, ResearchSourceMeta, WatchlistItem } from '@/types/research';
import { CURRENT_KEY, STORAGE_KEY, type LocalConversation } from '@/components/chat/types';

export interface LocalEpisodicItem {
  id: string;
  conversationId?: string | null;
  eventType: string;
  title: string;
  summary: string;
  entities: string[];
  documentIds: string[];
  outcome?: string | null;
  importance: number;
  confidence: number;
  eventTimestamp: string;
  relevance?: number;
}

export interface LocalLongTermItem {
  id: string;
  category: 'semantic' | 'procedural' | 'preference' | 'project';
  memoryKey?: string | null;
  title: string;
  value: string;
  summary: string;
  sourceType?: string | null;
  confidence: number;
  importance: number;
  sensitivity: string;
  status: string;
  version: number;
  updatedAt: string;
}

export interface LocalDocumentItem {
  id: string;
  title: string;
  fileName: string;
  fileType: string;
  fileSize?: number | null;
  documentCategory: string;
  publicationDate?: string | null;
  reportingPeriod?: string | null;
  reportingBasis?: string | null;
  ingestionStatus: string;
  ingestionError?: string | null;
  pageCount?: number | null;
  chunkCount?: number | null;
  version: number;
  createdAt: string;
}

export interface LocalDocumentChunk {
  id: string;
  documentId: string;
  documentTitle: string;
  chunkIndex: number;
  content: string;
  contentType: string;
  pageNumber?: number | null;
  sectionTitle?: string | null;
}

export interface LocalRetrievedChunk {
  documentId: string;
  documentTitle: string;
  chunkIndex: number;
  content: string;
  contentType: string;
  pageNumber?: number | null;
  sectionTitle?: string | null;
  score: number;
}

export interface LocalArchivedReport {
  id: string;
  companyName: string;
  ticker: string;
  exchange: string;
  query: string;
  status: string;
  createdAt: string;
  report: ResearchReport;
  sources: ResearchSourceMeta[];
}

export interface LocalMemorySnapshot {
  workingMemories: RetrievedMemory[];
  episodicMemories: LocalEpisodicItem[];
  longTermMemories: LocalLongTermItem[];
  documentPassages: LocalRetrievedChunk[];
  watchlistTickers: string[];
}

export interface LocalSearchResult {
  id: string;
  source: 'memory' | 'journal';
  type: string;
  title: string;
  summary: string;
  relevance: number;
  recency: number;
  importance: number;
  createdAt: string;
  updatedAt: string;
  entities: string[];
  metadata?: Record<string, unknown>;
}

export interface LocalBackupPackage {
  version: string;
  exportedAt: string;
  ownerKey: string;
  counts: {
    workingMemories: number;
    episodicEvents: number;
    longTermMemories: number;
    conversations: number;
    messages: number;
    documents: number;
    chunks: number;
    watchlist?: number;
    signals?: number;
    trades?: number;
    reports?: number;
  };
  data: {
    workingMemories: MemoryRecordData[];
    episodicEvents: LocalEpisodicItem[];
    longTermMemories: LocalLongTermItem[];
    conversations: LocalConversation[];
    messages: unknown[];
    documents: LocalDocumentItem[];
    chunks: LocalDocumentChunk[];
    watchlist?: WatchlistItem[];
    signals?: StrategySignalRecord[];
    trades?: TradeJournalRecord[];
    reports?: LocalArchivedReport[];
  };
}

const DB_NAME = 'jaro_local_db_v1';
const DB_VERSION = 1;
const STORE_NAME = 'kv';
const FALLBACK_PREFIX = 'jaro_ldb_';

type StoreKey =
  | 'watchlist'
  | 'memories'
  | 'episodes'
  | 'long_term'
  | 'documents'
  | 'document_chunks'
  | 'signals'
  | 'trades'
  | 'reports';

let dbPromise: Promise<IDBDatabase | null> | null = null;
const memoryCache = new Map<StoreKey, unknown>();

function openDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
}

async function readCollection<T>(key: StoreKey): Promise<T[]> {
  if (typeof window === 'undefined') return [];
  if (memoryCache.has(key)) {
    const cached = memoryCache.get(key);
    if (Array.isArray(cached)) return cached as T[];
  }

  const db = await openDb();
  if (db) {
    const fromIdb = await new Promise<T[] | null>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(key);
        req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as T[]) : null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    if (fromIdb) {
      memoryCache.set(key, fromIdb);
      return fromIdb;
    }
  }

  try {
    const raw = localStorage.getItem(`${FALLBACK_PREFIX}${key}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        memoryCache.set(key, parsed);
        return parsed as T[];
      }
    }
  } catch {
    // ignore storage parse failure
  }
  return [];
}

async function writeCollection<T>(key: StoreKey, items: T[]): Promise<void> {
  if (typeof window === 'undefined') return;
  memoryCache.set(key, items);

  const db = await openDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(items, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  // Keep lightweight mirror in localStorage for non-chunk stores
  if (key !== 'document_chunks') {
    try {
      localStorage.setItem(`${FALLBACK_PREFIX}${key}`, JSON.stringify(items));
    } catch {
      // ignore quota limits if large reports/documents fill localStorage; IndexedDB still holds them
    }
  }
}

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9.\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length > 2),
  );
}

function lexicalOverlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let matches = 0;
  a.forEach((token) => {
    if (b.has(token)) matches += 1;
  });
  return matches / Math.min(a.size, b.size);
}

function normalizeEntities(entities: string[]): string[] {
  return [...new Set(entities.map((e) => e.trim().toUpperCase()).filter(Boolean))].slice(0, 16);
}

function recencyDecay(isoDate: string, halfLifeDays = 30): number {
  const ts = new Date(isoDate).getTime();
  if (!Number.isFinite(ts)) return 0.5;
  const ageDays = Math.max(0, (Date.now() - ts) / 86_400_000);
  return Math.exp(-ageDays / halfLifeDays);
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

// ─────────────────────────────────────────────────────────────────
// 1. Watchlist
// ─────────────────────────────────────────────────────────────────

export async function listLocalWatchlist(): Promise<WatchlistItem[]> {
  const items = await readCollection<WatchlistItem>('watchlist');
  return [...items].sort((a, b) => new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime());
}

export async function addLocalWatchlistItem(company: {
  name: string;
  ticker: string;
  exchange?: string;
  id?: string;
}): Promise<WatchlistItem> {
  const items = await readCollection<WatchlistItem>('watchlist');
  const ticker = company.ticker.trim().toUpperCase();
  const exchange = (company.exchange === 'BSE' ? 'BSE' : 'NSE').toUpperCase();
  const existingIdx = items.findIndex(
    (item) => item.ticker.toUpperCase() === ticker && item.exchange.toUpperCase() === exchange,
  );
  const now = new Date().toISOString();
  if (existingIdx >= 0) {
    const updated: WatchlistItem = {
      ...items[existingIdx],
      companyName: company.name.trim() || items[existingIdx].companyName,
      addedAt: now,
    };
    const next = [...items];
    next[existingIdx] = updated;
    await writeCollection('watchlist', next);
    return updated;
  }
  const created: WatchlistItem = {
    id: company.id || `wl_${ticker}_${exchange}_${crypto.randomUUID().slice(0, 8)}`,
    companyId: `cmp_${ticker}_${exchange}`,
    companyName: company.name.trim() || ticker,
    ticker,
    exchange,
    addedAt: now,
  };
  await writeCollection('watchlist', [created, ...items]);
  return created;
}

export async function removeLocalWatchlistItem(idOrTicker: string): Promise<void> {
  const items = await readCollection<WatchlistItem>('watchlist');
  const target = idOrTicker.trim().toUpperCase();
  const filtered = items.filter(
    (item) => item.id !== idOrTicker && item.ticker.toUpperCase() !== target,
  );
  await writeCollection('watchlist', filtered);
}

export async function mergeServerWatchlist(serverItems: WatchlistItem[]): Promise<WatchlistItem[]> {
  const local = await listLocalWatchlist();
  const byKey = new Map<string, WatchlistItem>();
  for (const item of local) {
    byKey.set(`${item.ticker.toUpperCase()}:${item.exchange.toUpperCase()}`, item);
  }
  for (const item of serverItems) {
    const key = `${item.ticker.toUpperCase()}:${item.exchange.toUpperCase()}`;
    const existing = byKey.get(key);
    byKey.set(key, existing ? { ...existing, ...item, lastResearch: item.lastResearch || existing.lastResearch } : item);
  }
  const merged = [...byKey.values()].sort(
    (a, b) => new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime(),
  );
  await writeCollection('watchlist', merged);
  return merged;
}

// ─────────────────────────────────────────────────────────────────
// 2. Working / In-Context & General Memories
// ─────────────────────────────────────────────────────────────────

export async function listLocalMemories(type?: MemoryType): Promise<MemoryRecordData[]> {
  const nowMs = Date.now();
  const all = await readCollection<MemoryRecordData>('memories');
  return all
    .filter((m) => m.active !== false && (!m.expiresAt || new Date(m.expiresAt).getTime() > nowMs))
    .filter((m) => !type || m.type === type)
    .sort((a, b) => b.importance - a.importance || new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}

export async function upsertLocalMemory(
  candidate: MemoryCandidate & { id?: string },
): Promise<MemoryRecordData | null> {
  const summary = candidate.summary.trim().slice(0, 1200);
  if (!summary) return null;
  const all = await readCollection<MemoryRecordData>('memories');
  const entities = normalizeEntities(candidate.entities ?? []);
  const now = new Date().toISOString();
  const scopeByConv = candidate.type === 'working' || candidate.type === 'episodic';

  const existingIdx = all.findIndex((item) => {
    if (!item.active || item.type !== candidate.type) return false;
    if (candidate.type === 'working') {
      return (item.conversationId ?? null) === (candidate.conversationId ?? null);
    }
    if (scopeByConv && (item.conversationId ?? null) !== (candidate.conversationId ?? null)) return false;
    return item.summary === summary;
  });

  const record: MemoryRecordData = {
    id: (existingIdx >= 0 ? all[existingIdx].id : candidate.id) || `mem_${crypto.randomUUID()}`,
    type: candidate.type,
    eventType: candidate.eventType ?? 'user_saved',
    conversationId: candidate.conversationId ?? null,
    summary,
    content: candidate.content ?? null,
    entities,
    sourceMessageId: candidate.sourceMessageId ?? null,
    sourceReportId: candidate.sourceReportId ?? null,
    confidence: clamp01(candidate.confidence ?? 0.8),
    importance: clamp01(candidate.importance ?? 0.6),
    active: true,
    expiresAt: candidate.expiresAt ? candidate.expiresAt.toISOString() : null,
    lastAccessedAt: now,
    createdAt: existingIdx >= 0 ? all[existingIdx].createdAt : now,
    updatedAt: now,
  };

  let next: MemoryRecordData[];
  if (existingIdx >= 0) {
    next = [...all];
    next[existingIdx] = record;
  } else {
    next = [record, ...all];
  }

  // Keep only latest working memory active per conversation
  if (candidate.type === 'working' && candidate.conversationId) {
    next = next.map((item) =>
      item.type === 'working' && item.conversationId === candidate.conversationId && item.id !== record.id
        ? { ...item, active: false }
        : item,
    );
  }

  await writeCollection('memories', next.slice(0, 300));
  return record;
}

export async function updateLocalMemory(
  id: string,
  patch: { summary?: string; importance?: number; active?: boolean },
): Promise<MemoryRecordData | null> {
  const all = await readCollection<MemoryRecordData>('memories');
  const idx = all.findIndex((m) => m.id === id);
  if (idx < 0) return null;
  const updated: MemoryRecordData = {
    ...all[idx],
    ...(patch.summary !== undefined ? { summary: patch.summary.trim().slice(0, 1200) } : {}),
    ...(patch.importance !== undefined ? { importance: clamp01(patch.importance) } : {}),
    ...(patch.active !== undefined ? { active: patch.active } : {}),
    updatedAt: new Date().toISOString(),
  };
  const next = [...all];
  next[idx] = updated;
  await writeCollection('memories', next);
  return updated;
}

export async function deleteLocalMemory(id: string): Promise<void> {
  const all = await readCollection<MemoryRecordData>('memories');
  await writeCollection('memories', all.filter((m) => m.id !== id));
}

export async function clearLocalMemories(): Promise<void> {
  await writeCollection('memories', []);
  await writeCollection('episodes', []);
  await writeCollection('long_term', []);
}

export async function retrieveLocalMemories(params: {
  query: string;
  conversationId?: string;
  entities?: string[];
  types?: MemoryType[];
  limit?: number;
}): Promise<RetrievedMemory[]> {
  const records = await listLocalMemories();
  const qTokens = tokenize(params.query);
  const reqEntities = new Set(normalizeEntities(params.entities ?? []));
  const pronounFollowUp = /\b(it|its|they|their|that company|same company|this stock|the stock|which one)\b/i.test(params.query);

  const ranked = records
    .filter((r) => !params.types?.length || params.types.includes(r.type))
    .filter((r) => r.type !== 'working' || r.conversationId === params.conversationId)
    .map((data) => {
      const memTokens = tokenize(`${data.summary} ${data.entities.join(' ')}`);
      const lexical = lexicalOverlap(qTokens, memTokens);
      const entityMatches = data.entities.filter((e) => reqEntities.has(e.toUpperCase())).length;
      const entityScore = reqEntities.size ? entityMatches / reqEntities.size : 0;
      const halfLife = data.type === 'working' ? 1 : data.type === 'episodic' ? 14 : 60;
      const recency = recencyDecay(data.updatedAt, halfLife);
      const workingBoost = data.type === 'working' && data.conversationId === params.conversationId ? 0.55 : 0;
      const episodicBoost = pronounFollowUp && data.type === 'episodic' ? 0.2 : 0;
      const relevance = Math.min(1, lexical * 0.38 + entityScore * 0.32 + recency * 0.12 + data.importance * 0.12 + workingBoost + episodicBoost);
      return { ...data, relevance, recency };
    })
    .filter((m) => m.relevance >= 0.15 || m.type === 'working')
    .sort((a, b) => b.relevance - a.relevance || b.importance - a.importance)
    .slice(0, params.limit ?? 8);

  return ranked;
}

// ─────────────────────────────────────────────────────────────────
// 3. Episodic Memories
// ─────────────────────────────────────────────────────────────────

export async function listLocalEpisodes(params?: { eventType?: string; limit?: number }): Promise<LocalEpisodicItem[]> {
  const all = await readCollection<LocalEpisodicItem>('episodes');
  return all
    .filter((ep) => !params?.eventType || ep.eventType === params.eventType)
    .sort((a, b) => new Date(b.eventTimestamp).getTime() - new Date(a.eventTimestamp).getTime())
    .slice(0, params?.limit ?? 100);
}

export async function upsertLocalEpisode(
  item: Partial<LocalEpisodicItem> & { title: string; summary: string },
): Promise<LocalEpisodicItem> {
  const all = await readCollection<LocalEpisodicItem>('episodes');
  const now = new Date().toISOString();
  const created: LocalEpisodicItem = {
    id: item.id || `ep_${crypto.randomUUID()}`,
    conversationId: item.conversationId ?? null,
    eventType: item.eventType ?? 'company_research',
    title: item.title.trim().slice(0, 200),
    summary: item.summary.trim().slice(0, 1500),
    entities: normalizeEntities(item.entities ?? []),
    documentIds: item.documentIds ?? [],
    outcome: item.outcome ?? 'success',
    importance: clamp01(item.importance ?? 0.65),
    confidence: clamp01(item.confidence ?? 0.8),
    eventTimestamp: item.eventTimestamp || now,
  };
  const deduped = all.filter(
    (e) =>
      e.id !== created.id &&
      !(e.conversationId && e.conversationId === created.conversationId && e.title === created.title),
  );
  await writeCollection('episodes', [created, ...deduped].slice(0, 250));
  return created;
}

export async function searchLocalEpisodes(
  query: string,
  entities: string[] = [],
  limit = 20,
): Promise<LocalEpisodicItem[]> {
  const all = await listLocalEpisodes({ limit: 200 });
  if (!query.trim() && !entities.length) return all.slice(0, limit);
  const qTokens = tokenize(query);
  const reqEntities = new Set(normalizeEntities(entities));

  return all
    .map((ep) => {
      const epTokens = tokenize(`${ep.title} ${ep.summary} ${ep.entities.join(' ')}`);
      const lexical = lexicalOverlap(qTokens, epTokens);
      const entityMatches = ep.entities.filter((e) => reqEntities.has(e.toUpperCase())).length;
      const entityScore = reqEntities.size ? entityMatches / reqEntities.size : 0;
      const recency = recencyDecay(ep.eventTimestamp, 21);
      const relevance = Math.min(1, lexical * 0.45 + entityScore * 0.35 + recency * 0.1 + ep.importance * 0.1);
      return { ...ep, relevance };
    })
    .filter((ep) => !query.trim() || (ep.relevance ?? 0) >= 0.12 || ep.title.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => (b.relevance ?? 0) - (a.relevance ?? 0))
    .slice(0, limit);
}

export async function deleteLocalEpisode(id: string): Promise<void> {
  const all = await readCollection<LocalEpisodicItem>('episodes');
  await writeCollection('episodes', all.filter((e) => e.id !== id));
}

// ─────────────────────────────────────────────────────────────────
// 4. Long-Term Memories
// ─────────────────────────────────────────────────────────────────

export async function listLocalLongTerm(category?: string): Promise<LocalLongTermItem[]> {
  const all = await readCollection<LocalLongTermItem>('long_term');
  return all
    .filter((m) => m.status !== 'deleted' && (!category || category === 'all' || m.category === category))
    .sort((a, b) => b.importance - a.importance || new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}

export async function upsertLocalLongTerm(
  item: Partial<LocalLongTermItem> & { category: LocalLongTermItem['category']; title: string; value: string },
): Promise<LocalLongTermItem> {
  const all = await readCollection<LocalLongTermItem>('long_term');
  const now = new Date().toISOString();
  const title = item.title.trim().slice(0, 120);
  const value = item.value.trim().slice(0, 2000);
  const memoryKey =
    item.memoryKey ||
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 64) ||
    crypto.randomUUID();

  const existingIdx = all.findIndex(
    (m) => (item.id && m.id === item.id) || (m.category === item.category && m.memoryKey === memoryKey),
  );
  const record: LocalLongTermItem = {
    id: existingIdx >= 0 ? all[existingIdx].id : item.id || `ltm_${crypto.randomUUID()}`,
    category: item.category,
    memoryKey,
    title,
    value,
    summary: item.summary?.trim() || `${title}: ${value}`.slice(0, 300),
    sourceType: item.sourceType ?? 'user_explicit',
    confidence: clamp01(item.confidence ?? 1),
    importance: clamp01(item.importance ?? 0.9),
    sensitivity: item.sensitivity ?? 'normal',
    status: 'active',
    version: existingIdx >= 0 ? all[existingIdx].version + 1 : 1,
    updatedAt: now,
  };
  const next = existingIdx >= 0 ? all.map((m, idx) => (idx === existingIdx ? record : m)) : [record, ...all];
  await writeCollection('long_term', next.slice(0, 250));
  return record;
}

export async function searchLocalLongTerm(query: string, category?: string, limit = 25): Promise<LocalLongTermItem[]> {
  const all = await listLocalLongTerm(category);
  if (!query.trim()) return all.slice(0, limit);
  const qTokens = tokenize(query);
  const lower = query.toLowerCase();
  return all
    .map((m) => {
      const mTokens = tokenize(`${m.title} ${m.value} ${m.summary}`);
      const score =
        lexicalOverlap(qTokens, mTokens) * 0.65 +
        (m.title.toLowerCase().includes(lower) || m.value.toLowerCase().includes(lower) ? 0.35 : 0);
      return { item: m, score };
    })
    .filter(({ score }) => score >= 0.1)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ item }) => item);
}

export async function deleteLocalLongTerm(id: string): Promise<void> {
  const all = await readCollection<LocalLongTermItem>('long_term');
  await writeCollection('long_term', all.filter((m) => m.id !== id));
}

// ─────────────────────────────────────────────────────────────────
// 5. Documents & Local RAG Chunks
// ─────────────────────────────────────────────────────────────────

export async function listLocalDocuments(): Promise<LocalDocumentItem[]> {
  const all = await readCollection<LocalDocumentItem>('documents');
  return [...all].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export async function saveLocalDocumentAndChunks(
  doc: LocalDocumentItem,
  chunks: LocalDocumentChunk[],
): Promise<void> {
  const docs = await readCollection<LocalDocumentItem>('documents');
  const filteredDocs = docs.filter((d) => d.id !== doc.id);
  await writeCollection('documents', [doc, ...filteredDocs]);

  const allChunks = await readCollection<LocalDocumentChunk>('document_chunks');
  const filteredChunks = allChunks.filter((c) => c.documentId !== doc.id);
  await writeCollection('document_chunks', [...filteredChunks, ...chunks].slice(-4000));
}

export async function deleteLocalDocument(id: string): Promise<void> {
  const docs = await readCollection<LocalDocumentItem>('documents');
  await writeCollection('documents', docs.filter((d) => d.id !== id));
  const chunks = await readCollection<LocalDocumentChunk>('document_chunks');
  await writeCollection('document_chunks', chunks.filter((c) => c.documentId !== id));
}

export async function searchLocalDocumentChunks(
  query: string,
  topK = 6,
): Promise<LocalRetrievedChunk[]> {
  const chunks = await readCollection<LocalDocumentChunk>('document_chunks');
  if (!chunks.length || !query.trim()) return [];
  const qTokens = tokenize(query);
  const lower = query.toLowerCase();

  return chunks
    .map((chunk) => {
      const cTokens = tokenize(`${chunk.documentTitle} ${chunk.sectionTitle ?? ''} ${chunk.content}`);
      const lexical = lexicalOverlap(qTokens, cTokens);
      const phraseBoost = chunk.content.toLowerCase().includes(lower) ? 0.35 : 0;
      const score = Math.min(1, lexical * 0.75 + phraseBoost);
      return {
        documentId: chunk.documentId,
        documentTitle: chunk.documentTitle,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        contentType: chunk.contentType,
        pageNumber: chunk.pageNumber ?? null,
        sectionTitle: chunk.sectionTitle ?? null,
        score,
      };
    })
    .filter((c) => c.score >= 0.12)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

/** Client-side text chunker fallback when uploading plain text/CSV/MD/JSON locally */
export function chunkPlainTextClient(params: {
  documentId: string;
  documentTitle: string;
  text: string;
}): LocalDocumentChunk[] {
  const cleaned = params.text.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return [];
  const CHUNK_SIZE = 1400;
  const OVERLAP = 200;
  const chunks: LocalDocumentChunk[] = [];
  let pos = 0;
  let idx = 0;
  while (pos < cleaned.length && idx < 200) {
    const slice = cleaned.slice(pos, pos + CHUNK_SIZE).trim();
    if (slice) {
      chunks.push({
        id: `${params.documentId}_c_${idx}`,
        documentId: params.documentId,
        documentTitle: params.documentTitle,
        chunkIndex: idx,
        content: slice,
        contentType: 'text',
        pageNumber: 1,
        sectionTitle: idx === 0 ? 'Document Start' : `Section ${idx + 1}`,
      });
      idx += 1;
    }
    if (pos + CHUNK_SIZE >= cleaned.length) break;
    pos += CHUNK_SIZE - OVERLAP;
  }
  return chunks;
}

// ─────────────────────────────────────────────────────────────────
// 6. Strategy Signals & Trade Journal
// ─────────────────────────────────────────────────────────────────

export async function listLocalSignals(): Promise<StrategySignalRecord[]> {
  const all = await readCollection<StrategySignalRecord>('signals');
  return [...all].sort((a, b) => new Date(b.detectedAt).getTime() - new Date(a.detectedAt).getTime());
}

export async function upsertLocalSignal(signal: StrategySignalRecord): Promise<StrategySignalRecord> {
  const all = await readCollection<StrategySignalRecord>('signals');
  const existingIdx = all.findIndex(
    (s) =>
      s.id === signal.id ||
      (s.ticker === signal.ticker &&
        s.strategyVersion === signal.strategyVersion &&
        s.marketTimestamp === signal.marketTimestamp),
  );
  const next = existingIdx >= 0
    ? all.map((s, idx) => (idx === existingIdx ? { ...s, ...signal } : s))
    : [signal, ...all];
  await writeCollection('signals', next.slice(0, 200));
  return signal;
}

export async function deleteLocalSignal(id: string): Promise<void> {
  const all = await readCollection<StrategySignalRecord>('signals');
  await writeCollection('signals', all.filter((s) => s.id !== id));
}

export async function listLocalTrades(): Promise<TradeJournalRecord[]> {
  const all = await readCollection<TradeJournalRecord>('trades');
  return [...all].sort((a, b) => new Date(b.entryAt).getTime() - new Date(a.entryAt).getTime());
}

export async function createLocalTrade(input: {
  id?: string;
  signalId?: string;
  instrumentKey: string;
  ticker: string;
  strategyId?: string;
  strategyVersion?: string;
  actualEntry: number;
  actualExit?: number;
  quantity: number;
  actualCharges?: number;
  entryAt: string;
  exitAt?: string;
  notes?: string;
}): Promise<TradeJournalRecord> {
  const all = await readCollection<TradeJournalRecord>('trades');
  const charges = input.actualCharges ?? 0;
  const realizedPnl =
    input.actualExit != null
      ? Math.round(((input.actualExit - input.actualEntry) * input.quantity - charges) * 100) / 100
      : null;
  const now = new Date().toISOString();
  const trade: TradeJournalRecord = {
    id: input.id || `trd_${crypto.randomUUID()}`,
    signalId: input.signalId ?? null,
    instrumentKey: input.instrumentKey,
    ticker: input.ticker.toUpperCase(),
    strategyId: input.strategyId ?? null,
    strategyVersion: input.strategyVersion ?? null,
    actualEntry: input.actualEntry,
    actualExit: input.actualExit ?? null,
    quantity: input.quantity,
    actualCharges: input.actualCharges ?? null,
    realizedPnl,
    entryAt: input.entryAt,
    exitAt: input.exitAt ?? null,
    notes: input.notes ?? null,
    userConfirmed: true,
    createdAt: now,
    updatedAt: now,
  };
  await writeCollection('trades', [trade, ...all.filter((t) => t.id !== trade.id)].slice(0, 250));
  return trade;
}

export async function deleteLocalTrade(id: string): Promise<void> {
  const all = await readCollection<TradeJournalRecord>('trades');
  await writeCollection('trades', all.filter((t) => t.id !== id));
}

export async function upsertLocalTrade(trade: TradeJournalRecord): Promise<void> {
  const all = await readCollection<TradeJournalRecord>('trades');
  const next = [trade, ...all.filter((t) => t.id !== trade.id)].slice(0, 250);
  await writeCollection('trades', next);
}

// ─────────────────────────────────────────────────────────────────
// 7. Archived Research Reports
// ─────────────────────────────────────────────────────────────────

export async function listLocalReports(): Promise<LocalArchivedReport[]> {
  const all = await readCollection<LocalArchivedReport>('reports');
  return [...all].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export async function getLocalReport(id: string): Promise<LocalArchivedReport | null> {
  const all = await readCollection<LocalArchivedReport>('reports');
  return all.find((r) => r.id === id) ?? null;
}

export async function saveLocalReport(entry: LocalArchivedReport): Promise<void> {
  const all = await readCollection<LocalArchivedReport>('reports');
  const deduped = all.filter((r) => r.id !== entry.id);
  await writeCollection('reports', [entry, ...deduped].slice(0, 40));
}

// ─────────────────────────────────────────────────────────────────
// 8. Unified Search, Context Snapshot & Chat Extraction Persistence
// ─────────────────────────────────────────────────────────────────

export async function searchLocalMemoryAndJournal(params: {
  query: string;
  types?: MemoryType[];
  includeJournal?: boolean;
  limit?: number;
}): Promise<LocalSearchResult[]> {
  const { query, types, includeJournal = false, limit = 20 } = params;
  const qTokens = tokenize(query);
  const lower = query.toLowerCase();
  const results: LocalSearchResult[] = [];

  const [memories, episodes, ltm] = await Promise.all([
    listLocalMemories(),
    listLocalEpisodes({ limit: 150 }),
    listLocalLongTerm(),
  ]);

  for (const m of memories) {
    if (types?.length && !types.includes(m.type)) continue;
    const tokensSet = tokenize(`${m.summary} ${m.entities.join(' ')}`);
    const lexical = lexicalOverlap(qTokens, tokensSet);
    const exactMatch = m.summary.toLowerCase().includes(lower) ? 0.35 : 0;
    const recency = recencyDecay(m.updatedAt, 30);
    const relevance = Math.min(1, lexical * 0.45 + exactMatch + recency * 0.1 + m.importance * 0.1);
    if (relevance >= 0.12 || m.type === 'working') {
      results.push({
        id: m.id,
        source: 'memory',
        type: m.type,
        title: m.summary.slice(0, 80),
        summary: m.summary,
        relevance,
        recency: Math.round(recency * 100) / 100,
        importance: m.importance,
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
        entities: m.entities,
        metadata: m.content ?? undefined,
      });
    }
  }

  if (!types?.length || types.includes('episodic')) {
    for (const ep of episodes) {
      const tokensSet = tokenize(`${ep.title} ${ep.summary} ${ep.entities.join(' ')}`);
      const lexical = lexicalOverlap(qTokens, tokensSet);
      const exactMatch = `${ep.title} ${ep.summary}`.toLowerCase().includes(lower) ? 0.35 : 0;
      const recency = recencyDecay(ep.eventTimestamp, 21);
      const relevance = Math.min(1, lexical * 0.45 + exactMatch + recency * 0.1 + ep.importance * 0.1);
      if (relevance >= 0.12) {
        results.push({
          id: ep.id,
          source: 'memory',
          type: 'episodic',
          title: ep.title,
          summary: ep.summary,
          relevance,
          recency: Math.round(recency * 100) / 100,
          importance: ep.importance,
          createdAt: ep.eventTimestamp,
          updatedAt: ep.eventTimestamp,
          entities: ep.entities,
        });
      }
    }
  }

  for (const item of ltm) {
    if (types?.length && !types.includes(item.category as MemoryType)) continue;
    const tokensSet = tokenize(`${item.title} ${item.value} ${item.summary}`);
    const lexical = lexicalOverlap(qTokens, tokensSet);
    const exactMatch = `${item.title} ${item.value}`.toLowerCase().includes(lower) ? 0.35 : 0;
    const recency = recencyDecay(item.updatedAt, 60);
    const relevance = Math.min(1, lexical * 0.45 + exactMatch + recency * 0.1 + item.importance * 0.1);
    if (relevance >= 0.12) {
      results.push({
        id: item.id,
        source: 'memory',
        type: item.category,
        title: item.title,
        summary: item.value,
        relevance,
        recency: Math.round(recency * 100) / 100,
        importance: item.importance,
        createdAt: item.updatedAt,
        updatedAt: item.updatedAt,
        entities: [],
      });
    }
  }

  if (includeJournal) {
    const signals = await listLocalSignals();
    for (const sig of signals) {
      const text = `${sig.ticker} ${sig.strategyId} ${sig.decisionStatus} ${sig.outcomeStatus}`;
      const tokensSet = tokenize(text);
      const lexical = lexicalOverlap(qTokens, tokensSet);
      const exactMatch = sig.ticker.toLowerCase().includes(lower) ? 0.45 : 0;
      const recency = recencyDecay(sig.detectedAt, 30);
      const relevance = Math.min(1, lexical * 0.45 + exactMatch + recency * 0.15);
      if (relevance >= 0.15) {
        results.push({
          id: sig.id,
          source: 'journal',
          type: 'shadow_signal',
          title: `${sig.exchange}:${sig.ticker} · ${sig.strategyId}`,
          summary: `${sig.decisionStatus} (${sig.outcomeStatus}) at Rs.${sig.snapshot.currentPrice}`,
          relevance,
          recency: Math.round(recency * 100) / 100,
          importance: 0.75,
          createdAt: sig.detectedAt,
          updatedAt: sig.closedAt ?? sig.detectedAt,
          entities: [sig.ticker],
        });
      }
    }
  }

  return results
    .sort((a, b) => b.relevance - a.relevance || b.importance - a.importance)
    .slice(0, limit);
}

export async function buildLocalContextSnapshot(params: {
  query: string;
  conversationId: string;
  activeTickers?: string[];
}): Promise<LocalMemorySnapshot> {
  const [workingMemories, episodicMemories, longTermMemories, documentPassages, watchlist] =
    await Promise.all([
      retrieveLocalMemories({
        query: params.query,
        conversationId: params.conversationId,
        entities: params.activeTickers,
        limit: 8,
      }),
      searchLocalEpisodes(params.query, params.activeTickers, 5),
      searchLocalLongTerm(params.query, undefined, 8).then(async (matched) => {
        if (matched.length >= 4) return matched;
        const allLtm = await listLocalLongTerm();
        const seen = new Set(matched.map((m) => m.id));
        return [...matched, ...allLtm.filter((m) => !seen.has(m.id))].slice(0, 8);
      }),
      searchLocalDocumentChunks(params.query, 4),
      listLocalWatchlist(),
    ]);

  return {
    workingMemories,
    episodicMemories,
    longTermMemories,
    documentPassages,
    watchlistTickers: watchlist.slice(0, 20).map((w) => `${w.exchange}:${w.ticker}`),
  };
}

export async function persistChatExtraction(payload: {
  extractedMemories?: {
    candidates?: MemoryCandidate[];
    episode?: Partial<LocalEpisodicItem> & { title: string; summary: string };
    longTerm?: Partial<LocalLongTermItem> & { category: LocalLongTermItem['category']; title: string; value: string };
  };
  strategySignal?: StrategySignalRecord | null;
  archivedReport?: LocalArchivedReport | null;
}): Promise<void> {
  try {
    if (payload.extractedMemories?.candidates?.length) {
      await Promise.all(
        payload.extractedMemories.candidates.map((c) => upsertLocalMemory(c)),
      );
    }
    if (payload.extractedMemories?.episode) {
      await upsertLocalEpisode(payload.extractedMemories.episode);
    }
    if (payload.extractedMemories?.longTerm) {
      await upsertLocalLongTerm(payload.extractedMemories.longTerm);
    }
    if (payload.strategySignal) {
      await upsertLocalSignal(payload.strategySignal);
    }
    if (payload.archivedReport) {
      await saveLocalReport(payload.archivedReport);
    }
  } catch (err) {
    console.warn('[local-db] Non-fatal persistence error:', err);
  }
}

export async function exportLocalBackup(identity: string): Promise<LocalBackupPackage> {
  const [memories, episodes, longTerm, documents, chunks, watchlist, signals, trades, reports] =
    await Promise.all([
      readCollection<MemoryRecordData>('memories'),
      readCollection<LocalEpisodicItem>('episodes'),
      readCollection<LocalLongTermItem>('long_term'),
      readCollection<LocalDocumentItem>('documents'),
      readCollection<LocalDocumentChunk>('document_chunks'),
      readCollection<WatchlistItem>('watchlist'),
      readCollection<StrategySignalRecord>('signals'),
      readCollection<TradeJournalRecord>('trades'),
      readCollection<LocalArchivedReport>('reports'),
    ]);

  let conversations: LocalConversation[] = [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) conversations = parsed;
    }
  } catch {
    conversations = [];
  }

  return {
    version: '2.0.0-local',
    exportedAt: new Date().toISOString(),
    ownerKey: identity,
    counts: {
      workingMemories: memories.length,
      episodicEvents: episodes.length,
      longTermMemories: longTerm.length,
      conversations: conversations.length,
      messages: conversations.reduce((acc, c) => acc + c.messages.length, 0),
      documents: documents.length,
      chunks: chunks.length,
      watchlist: watchlist.length,
      signals: signals.length,
      trades: trades.length,
      reports: reports.length,
    },
    data: {
      workingMemories: memories,
      episodicEvents: episodes,
      longTermMemories: longTerm,
      conversations,
      messages: [],
      documents,
      chunks,
      watchlist,
      signals,
      trades,
      reports,
    },
  };
}

export async function importLocalBackup(pkg: Partial<LocalBackupPackage>): Promise<{
  success: boolean;
  imported: Record<string, number>;
}> {
  const data = pkg?.data;
  if (!data) return { success: false, imported: {} };
  const imported: Record<string, number> = {};

  if (Array.isArray(data.workingMemories)) {
    for (const item of data.workingMemories) {
      if (item && typeof item.summary === 'string') {
        await upsertLocalMemory({
          id: item.id,
          type: item.type ?? 'working',
          eventType: item.eventType ?? undefined,
          conversationId: item.conversationId ?? undefined,
          summary: item.summary,
          content: item.content ?? undefined,
          entities: item.entities ?? [],
          confidence: item.confidence,
          importance: item.importance,
        });
      }
    }
    imported.workingMemories = data.workingMemories.length;
  }

  if (Array.isArray(data.episodicEvents)) {
    for (const ep of data.episodicEvents) {
      if (ep && typeof ep.title === 'string' && typeof ep.summary === 'string') {
        await upsertLocalEpisode(ep);
      }
    }
    imported.episodicEvents = data.episodicEvents.length;
  }

  if (Array.isArray(data.longTermMemories)) {
    for (const ltm of data.longTermMemories) {
      if (ltm && typeof ltm.title === 'string' && typeof ltm.value === 'string') {
        await upsertLocalLongTerm({
          ...ltm,
          category: ltm.category ?? 'preference',
        });
      }
    }
    imported.longTermMemories = data.longTermMemories.length;
  }

  if (Array.isArray(data.watchlist)) {
    await mergeServerWatchlist(data.watchlist);
    imported.watchlist = data.watchlist.length;
  }

  if (Array.isArray(data.signals)) {
    for (const sig of data.signals) {
      if (sig?.id && sig?.ticker) await upsertLocalSignal(sig);
    }
    imported.signals = data.signals.length;
  }

  if (Array.isArray(data.trades)) {
    for (const trade of data.trades) {
      if (trade?.id && trade?.ticker) await upsertLocalTrade(trade);
    }
    imported.trades = data.trades.length;
  }

  if (Array.isArray(data.reports)) {
    for (const report of data.reports) {
      if (report?.id && report?.report) await saveLocalReport(report);
    }
    imported.reports = data.reports.length;
  }

  if (Array.isArray(data.documents)) {
    const existingChunks = Array.isArray(data.chunks) ? data.chunks : [];
    for (const doc of data.documents) {
      const docChunks = existingChunks.filter((c) => c.documentId === doc.id);
      await saveLocalDocumentAndChunks(doc, docChunks);
    }
    imported.documents = data.documents.length;
  }

  if (Array.isArray(data.conversations) && data.conversations.length > 0) {
    try {
      const currentRaw = localStorage.getItem(STORAGE_KEY);
      const current = currentRaw ? (JSON.parse(currentRaw) as LocalConversation[]) : [];
      const mergedMap = new Map<string, LocalConversation>();
      [...current, ...data.conversations].forEach((c) => {
        if (c?.id) mergedMap.set(c.id, c);
      });
      const merged = [...mergedMap.values()].slice(0, 30);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
      if (!localStorage.getItem(CURRENT_KEY) && merged[0]) {
        localStorage.setItem(CURRENT_KEY, merged[0].id);
      }
      imported.conversations = data.conversations.length;
    } catch {
      // ignore
    }
  }

  return { success: true, imported };
}
