'use client';

import { useCallback, useEffect, useRef, useState, type ChangeEvent, type CSSProperties } from 'react';
import {
  BrainCircuit,
  Calendar,
  CheckCircle2,
  Clock,
  Database,
  Download,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import type { MemoryRecordData } from '@/types/memory';
import { ensureSignedSession, getMemoryEnabled, getMemoryIdentity, memoryAuthorization, setMemoryEnabled } from '@/lib/memory/client';
import {
  chunkPlainTextClient,
  deleteLocalDocument,
  deleteLocalEpisode,
  deleteLocalLongTerm,
  deleteLocalMemory,
  exportLocalBackup,
  importLocalBackup,
  listLocalDocuments,
  listLocalEpisodes,
  listLocalLongTerm,
  listLocalMemories,
  saveLocalDocumentAndChunks,
  searchLocalDocumentChunks,
  searchLocalEpisodes,
  searchLocalLongTerm,
  upsertLocalEpisode,
  upsertLocalLongTerm,
  upsertLocalMemory,
  type LocalDocumentChunk,
  type LocalDocumentItem,
  type LocalEpisodicItem,
  type LocalLongTermItem,
  type LocalRetrievedChunk,
} from '@/lib/local-db/store';

type ActiveTab = 'in_context' | 'episodic' | 'long_term' | 'documents';

const cardSurfaceStyle: CSSProperties = {
  padding: '1.15rem',
  borderRadius: '12px',
  background: 'var(--bg-card)',
  border: '1px solid var(--border-default)',
};

const subItemStyle: CSSProperties = {
  padding: '0.85rem 1rem',
  borderRadius: '8px',
  background: 'var(--bg-elevated)',
  border: '1px solid var(--border-subtle)',
  display: 'flex',
  flexDirection: 'column',
  gap: '0.4rem',
};

const inputFieldStyle: CSSProperties = {
  width: '100%',
  padding: '0.55rem 0.8rem',
  borderRadius: '8px',
  background: 'var(--bg-elevated)',
  border: '1px solid var(--border-default)',
  color: 'var(--text-primary)',
  fontSize: '0.8rem',
};

export default function MemoryPage() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('in_context');
  const [enabled, setEnabledState] = useState(true);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Tab 1: In-Context (Working Memories)
  const [workingMemories, setWorkingMemories] = useState<MemoryRecordData[]>([]);
  const [newWorkingNote, setNewWorkingNote] = useState('');

  // Tab 2: Episodic Memories
  const [episodes, setEpisodes] = useState<LocalEpisodicItem[]>([]);
  const [episodeTypeFilter, setEpisodeTypeFilter] = useState<string>('all');

  // Tab 3: Long-Term Memories
  const [ltmList, setLtmList] = useState<LocalLongTermItem[]>([]);
  const [ltmCategoryFilter, setLtmCategoryFilter] = useState<string>('all');
  const [newLtmCategory, setNewLtmCategory] = useState<'semantic' | 'procedural' | 'preference' | 'project'>('preference');
  const [newLtmTitle, setNewLtmTitle] = useState('');
  const [newLtmValue, setNewLtmValue] = useState('');

  // Tab 4: Documents (RAG)
  const [documents, setDocuments] = useState<LocalDocumentItem[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadCategory, setUploadCategory] = useState('annual_report');
  const [uploadPeriod, setUploadPeriod] = useState('');
  const [docSearchQuery, setDocSearchQuery] = useState('');
  const [searchedChunks, setSearchedChunks] = useState<LocalRetrievedChunk[]>([]);
  const [isSearchingDocs, setIsSearchingDocs] = useState(false);

  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4000);
  };

  // ── Loaders (Local-first + Best-effort Server Sync) ──────────────
  const loadInContext = useCallback(async () => {
    const localWorking = await listLocalMemories('working').catch(() => []);
    setWorkingMemories(localWorking);

    const token = await ensureSignedSession().catch(() => getMemoryIdentity());
    const res = await fetch('/api/memory?type=working', {
      headers: memoryAuthorization(token),
      cache: 'no-store',
    }).catch(() => null);
    if (res && res.ok) {
      const data = await res.json().catch(() => null);
      const serverItems = Array.isArray(data?.memories) ? (data.memories as MemoryRecordData[]) : [];
      if (serverItems.length > 0) {
        for (const item of serverItems) {
          await upsertLocalMemory({
            id: item.id,
            type: item.type,
            eventType: item.eventType ?? undefined,
            conversationId: item.conversationId ?? undefined,
            summary: item.summary,
            content: item.content ?? undefined,
            entities: item.entities ?? [],
            confidence: item.confidence,
            importance: item.importance,
          });
        }
        setWorkingMemories(await listLocalMemories('working'));
      }
    }
  }, []);

  const loadEpisodes = useCallback(async () => {
    const typeFilter = episodeTypeFilter !== 'all' ? episodeTypeFilter : undefined;
    const localEps = searchQuery.trim()
      ? (await searchLocalEpisodes(searchQuery.trim(), [], 60)).filter((ep) => !typeFilter || ep.eventType === typeFilter)
      : await listLocalEpisodes({ eventType: typeFilter, limit: 60 });
    setEpisodes(localEps);

    const token = await ensureSignedSession().catch(() => getMemoryIdentity());
    const qParam = searchQuery ? `&q=${encodeURIComponent(searchQuery)}` : '';
    const tParam = typeFilter ? `&eventType=${encodeURIComponent(typeFilter)}` : '';
    const res = await fetch(`/api/memory/episodes?limit=50${qParam}${tParam}`, {
      headers: memoryAuthorization(token),
      cache: 'no-store',
    }).catch(() => null);
    if (res && res.ok) {
      const data = await res.json().catch(() => null);
      const serverEps = Array.isArray(data?.episodes) ? (data.episodes as LocalEpisodicItem[]) : [];
      if (serverEps.length > 0) {
        for (const ep of serverEps) {
          await upsertLocalEpisode(ep);
        }
        const updated = searchQuery.trim()
          ? (await searchLocalEpisodes(searchQuery.trim(), [], 60)).filter((ep) => !typeFilter || ep.eventType === typeFilter)
          : await listLocalEpisodes({ eventType: typeFilter, limit: 60 });
        setEpisodes(updated);
      }
    }
  }, [searchQuery, episodeTypeFilter]);

  const loadLongTerm = useCallback(async () => {
    const cat = ltmCategoryFilter !== 'all' ? ltmCategoryFilter : undefined;
    const localLtm = searchQuery.trim()
      ? await searchLocalLongTerm(searchQuery.trim(), cat, 60)
      : await listLocalLongTerm(cat);
    setLtmList(localLtm);

    const token = await ensureSignedSession().catch(() => getMemoryIdentity());
    const qParam = searchQuery ? `&q=${encodeURIComponent(searchQuery)}` : '';
    const cParam = cat ? `&category=${encodeURIComponent(cat)}` : '';
    const res = await fetch(`/api/memory/long-term?limit=50${qParam}${cParam}`, {
      headers: memoryAuthorization(token),
      cache: 'no-store',
    }).catch(() => null);
    if (res && res.ok) {
      const data = await res.json().catch(() => null);
      const serverLtm = Array.isArray(data?.memories) ? (data.memories as LocalLongTermItem[]) : [];
      if (serverLtm.length > 0) {
        for (const item of serverLtm) {
          await upsertLocalLongTerm(item);
        }
        setLtmList(
          searchQuery.trim()
            ? await searchLocalLongTerm(searchQuery.trim(), cat, 60)
            : await listLocalLongTerm(cat),
        );
      }
    }
  }, [searchQuery, ltmCategoryFilter]);

  const loadDocuments = useCallback(async () => {
    const localDocs = await listLocalDocuments().catch(() => []);
    setDocuments(localDocs);

    const token = await ensureSignedSession().catch(() => getMemoryIdentity());
    const res = await fetch('/api/documents', {
      headers: memoryAuthorization(token),
      cache: 'no-store',
    }).catch(() => null);
    if (res && res.ok) {
      const data = await res.json().catch(() => null);
      const serverDocs = Array.isArray(data?.documents) ? (data.documents as LocalDocumentItem[]) : [];
      if (serverDocs.length > 0) {
        const merged = new Map<string, LocalDocumentItem>();
        localDocs.forEach((d) => merged.set(d.id, d));
        serverDocs.forEach((d) => {
          if (!merged.has(d.id)) merged.set(d.id, d);
        });
        setDocuments(
          [...merged.values()].sort(
            (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
          ),
        );
      }
    }
  }, []);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      await Promise.all([
        loadInContext(),
        loadEpisodes(),
        loadLongTerm(),
        loadDocuments(),
      ]);
    } catch {
      showToast('Loaded device memory.', 'success');
    } finally {
      setLoading(false);
    }
  }, [loadInContext, loadEpisodes, loadLongTerm, loadDocuments]);

  useEffect(() => {
    setEnabledState(getMemoryEnabled());
    void refreshAll();
  }, [refreshAll]);

  const toggleEnabled = () => {
    const next = !enabled;
    setEnabledState(next);
    setMemoryEnabled(next);
    showToast(next ? 'Device memory enabled.' : 'Memory injection paused.');
  };

  // ── Actions: Tab 1 (Working / In-Context) ────────────────────────
  const createWorkingItem = async () => {
    const text = newWorkingNote.trim();
    if (!text) {
      showToast('Enter context note text first.', 'error');
      return;
    }
    await upsertLocalMemory({
      type: 'working',
      eventType: 'user_saved',
      summary: text,
      entities: [],
      confidence: 1,
      importance: 0.9,
    });
    const token = await ensureSignedSession().catch(() => getMemoryIdentity());
    await fetch('/api/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...memoryAuthorization(token) },
      body: JSON.stringify({ type: 'working', eventType: 'user_saved', summary: text, importance: 0.9 }),
    }).catch(() => null);
    setNewWorkingNote('');
    await loadInContext();
    showToast('In-context note saved on device.');
  };

  const deleteWorkingItem = async (id: string) => {
    await deleteLocalMemory(id);
    const token = await ensureSignedSession().catch(() => getMemoryIdentity());
    await fetch(`/api/memory?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: memoryAuthorization(token),
    }).catch(() => null);
    setWorkingMemories((prev) => prev.filter((m) => m.id !== id));
    showToast('Working memory removed.');
  };

  // ── Actions: Tab 2 (Episodic) ────────────────────────────────────
  const deleteEpisodeItem = async (id: string) => {
    if (!confirm('Delete this episodic event?')) return;
    await deleteLocalEpisode(id);
    const token = await ensureSignedSession().catch(() => getMemoryIdentity());
    await fetch(`/api/memory/episodes?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: memoryAuthorization(token),
    }).catch(() => null);
    setEpisodes((prev) => prev.filter((e) => e.id !== id));
    showToast('Episodic event deleted.');
  };

  // ── Actions: Tab 3 (Long-Term) ───────────────────────────────────
  const createLongTermItem = async () => {
    if (!newLtmTitle.trim() || !newLtmValue.trim()) {
      showToast('Title and value are required.', 'error');
      return;
    }
    const title = newLtmTitle.trim();
    const value = newLtmValue.trim();
    await upsertLocalLongTerm({
      category: newLtmCategory,
      title,
      value,
      sourceType: 'user_explicit',
      confidence: 1.0,
      importance: 0.9,
    });
    const token = await ensureSignedSession().catch(() => getMemoryIdentity());
    await fetch('/api/memory/long-term', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...memoryAuthorization(token) },
      body: JSON.stringify({
        category: newLtmCategory,
        title,
        value,
        sourceType: 'user_explicit',
      }),
    }).catch(() => null);
    setNewLtmTitle('');
    setNewLtmValue('');
    await loadLongTerm();
    showToast('Long-term memory saved on device.');
  };

  const deleteLongTermItem = async (id: string) => {
    if (!confirm('Delete this durable knowledge record?')) return;
    await deleteLocalLongTerm(id);
    const token = await ensureSignedSession().catch(() => getMemoryIdentity());
    await fetch(`/api/memory/long-term?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: memoryAuthorization(token),
    }).catch(() => null);
    setLtmList((prev) => prev.filter((m) => m.id !== id));
    showToast('Record deleted.');
  };

  // ── Actions: Tab 4 (Documents) ───────────────────────────────────
  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploading(true);
    const identity = await ensureSignedSession().catch(() => getMemoryIdentity());
    const formData = new FormData();
    formData.append('file', file);
    formData.append('title', file.name.replace(/\.[^/.]+$/, ''));
    formData.append('category', uploadCategory);
    if (uploadPeriod) formData.append('reportingPeriod', uploadPeriod);

    let savedLocally = false;
    try {
      const res = await fetch('/api/documents', {
        method: 'POST',
        headers: memoryAuthorization(identity),
        body: formData,
      });
      if (res.ok) {
        const payload = await res.json().catch(() => null);
        const result = payload?.result;
        if (result?.documentRecord && Array.isArray(result?.parsedChunks)) {
          await saveLocalDocumentAndChunks(result.documentRecord, result.parsedChunks);
          savedLocally = true;
        }
      }
    } catch {
      // Fallback below for plain-text formats
    }

    if (!savedLocally) {
      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
      if (['txt', 'md', 'csv', 'json', 'html', 'htm'].includes(ext)) {
        try {
          const text = await file.text();
          const docId = `doc_${crypto.randomUUID()}`;
          const docTitle = file.name.replace(/\.[^/.]+$/, '');
          const chunks = chunkPlainTextClient({
            documentId: docId,
            documentTitle: docTitle,
            text,
          });
          await saveLocalDocumentAndChunks(
            {
              id: docId,
              title: docTitle,
              fileName: file.name,
              fileType: ext,
              fileSize: file.size,
              documentCategory: uploadCategory,
              reportingPeriod: uploadPeriod || null,
              ingestionStatus: 'indexed',
              pageCount: 1,
              chunkCount: chunks.length,
              version: 1,
              createdAt: new Date().toISOString(),
            },
            chunks,
          );
          savedLocally = true;
        } catch {
          savedLocally = false;
        }
      }
    }

    if (savedLocally) {
      showToast(`Document "${file.name}" indexed into local device storage!`);
      await loadDocuments();
    } else {
      showToast('Could not index this file. Try PDF/DOCX/XLSX or TXT/CSV.', 'error');
    }

    setIsUploading(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const deleteDocItem = async (id: string) => {
    if (!confirm('Delete this document and all its indexed chunks?')) return;
    await deleteLocalDocument(id);
    const token = await ensureSignedSession().catch(() => getMemoryIdentity());
    await fetch(`/api/documents?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: memoryAuthorization(token),
    }).catch(() => null);
    setDocuments((prev) => prev.filter((d) => d.id !== id));
    showToast('Document deleted from device.');
  };

  const runDocSearch = async () => {
    if (!docSearchQuery.trim()) return;
    setIsSearchingDocs(true);
    try {
      const localHits = await searchLocalDocumentChunks(docSearchQuery.trim(), 6);
      const token = await ensureSignedSession().catch(() => getMemoryIdentity());
      const res = await fetch('/api/documents/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...memoryAuthorization(token) },
        body: JSON.stringify({ query: docSearchQuery.trim(), topK: 6 }),
      }).catch(() => null);
      const serverData = res && res.ok ? await res.json().catch(() => null) : null;
      const serverHits = Array.isArray(serverData?.chunks) ? (serverData.chunks as LocalRetrievedChunk[]) : [];

      const byKey = new Map<string, LocalRetrievedChunk>();
      [...localHits, ...serverHits].forEach((chunk) => {
        const key = `${chunk.documentId}:${chunk.chunkIndex}`;
        const existing = byKey.get(key);
        if (!existing || chunk.score > existing.score) byKey.set(key, chunk);
      });
      setSearchedChunks([...byKey.values()].sort((a, b) => b.score - a.score).slice(0, 6));
    } catch {
      showToast('Document search failed.', 'error');
    } finally {
      setIsSearchingDocs(false);
    }
  };

  // ── Device Backup Export/Import ──────────────────────────────────
  const handleExport = async () => {
    const identity = getMemoryIdentity();
    const localPkg = await exportLocalBackup(identity);
    const blob = new Blob([JSON.stringify(localPkg, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `jaro_device_backup_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Full device memory & workspace backup exported.');
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const pkg = JSON.parse(text);
      const res = await importLocalBackup(pkg);
      if (res.success) {
        const identity = await ensureSignedSession().catch(() => getMemoryIdentity());
        await fetch('/api/memory/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...memoryAuthorization(identity) },
          body: JSON.stringify(pkg),
        }).catch(() => null);
        showToast('Device memory backup restored!');
        await refreshAll();
      } else {
        showToast('Backup file did not contain valid Jaro AI data.', 'error');
      }
    } catch {
      showToast('Invalid backup file JSON.', 'error');
    } finally {
      if (importInputRef.current) importInputRef.current.value = '';
    }
  };

  return (
    <div className="page-container memory-page" style={{ maxWidth: '1080px', margin: '0 auto' }}>
      {toast && (
        <div
          style={{
            position: 'fixed',
            bottom: '5rem',
            right: '1.25rem',
            zIndex: 9999,
            padding: '0.75rem 1.25rem',
            borderRadius: '8px',
            backgroundColor: toast.type === 'success' ? '#059669' : '#dc2626',
            color: '#fff',
            fontSize: '0.82rem',
            boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
          }}
        >
          {toast.type === 'success' ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
          <span>{toast.message}</span>
        </div>
      )}

      <header className="section-page-header memory-page-header">
        <span className="section-eyebrow">On-Device Intelligence Layer</span>
        <h1 className="memory-page-title">Memory &amp; Document Intelligence</h1>
        <p className="memory-page-desc">
          Stored directly in your device&apos;s local database: In-Context, Episodic, Long-Term preferences, and Document RAG.
        </p>
      </header>

      <div className="card memory-status-card">
        <div className="memory-status-info">
          <BrainCircuit size={22} className="text-accent" />
          <div>
            <strong className="memory-status-title">
              Memory System: {enabled ? 'Active (Local Device)' : 'Disabled'}
            </strong>
            <span className="memory-status-note">
              {enabled ? 'Saved automatically on this phone/browser & retrieved in chat' : 'Memory injection paused for research'}
            </span>
          </div>
        </div>

        <div className="memory-action-buttons-grid">
          <button type="button" className="btn btn-secondary memory-action-btn" onClick={toggleEnabled}>
            {enabled ? 'Disable' : 'Enable'}
          </button>

          <button
            type="button"
            className="btn btn-secondary memory-action-btn"
            onClick={handleExport}
            title="Download full JSON backup of device memories, watchlist, journal & documents"
          >
            <Download size={13} />
            <span>Export Backup</span>
          </button>

          <label className="btn btn-secondary memory-action-btn memory-restore-label">
            <Upload size={13} />
            <span>Restore Backup</span>
            <input ref={importInputRef} type="file" accept=".json" onChange={handleImportFile} style={{ display: 'none' }} />
          </label>

          <button type="button" className="btn btn-secondary memory-action-btn" onClick={refreshAll} disabled={loading}>
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* 4-Tier Navigation Tabs */}
      <div className="memory-categories-grid" role="tablist" aria-label="Memory categories">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'in_context'}
          onClick={() => { setActiveTab('in_context'); setSearchQuery(''); }}
          className={`memory-category-card ${activeTab === 'in_context' ? 'is-active' : ''}`}
        >
          <div className="category-card-top">
            <Layers size={17} className="category-icon" />
            <span className="category-count">{workingMemories.length}</span>
          </div>
          <span className="category-title">In-Context Memory</span>
          <span className="category-desc">Active session context</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'episodic'}
          onClick={() => { setActiveTab('episodic'); setSearchQuery(''); }}
          className={`memory-category-card ${activeTab === 'episodic' ? 'is-active' : ''}`}
        >
          <div className="category-card-top">
            <Clock size={17} className="category-icon" />
            <span className="category-count">{episodes.length}</span>
          </div>
          <span className="category-title">Episodic Memory</span>
          <span className="category-desc">Task &amp; trade episodes</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'long_term'}
          onClick={() => { setActiveTab('long_term'); setSearchQuery(''); }}
          className={`memory-category-card ${activeTab === 'long_term' ? 'is-active' : ''}`}
        >
          <div className="category-card-top">
            <Sparkles size={17} className="category-icon" />
            <span className="category-count">{ltmList.length}</span>
          </div>
          <span className="category-title">Long-Term Memory</span>
          <span className="category-desc">Rules &amp; preferences</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'documents'}
          onClick={() => { setActiveTab('documents'); setSearchQuery(''); }}
          className={`memory-category-card ${activeTab === 'documents' ? 'is-active' : ''}`}
        >
          <div className="category-card-top">
            <Database size={17} className="category-icon" />
            <span className="category-count">{documents.length}</span>
          </div>
          <span className="category-title">Document RAG</span>
          <span className="category-desc">Audited filings &amp; reports</span>
        </button>
      </div>

      {/* ── TAB 1: IN-CONTEXT MEMORY ────────────────────────────────── */}
      {activeTab === 'in_context' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div className="card" style={cardSurfaceStyle}>
            <h3 style={{ fontSize: '0.95rem', fontWeight: 700, margin: '0 0 0.5rem 0', display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--text-primary)' }}>
              <Layers size={18} style={{ color: 'var(--accent)' }} />
              <span>Active Working Context</span>
            </h3>
            <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', margin: '0 0 0.85rem 0' }}>
              In-context memory tracks entities, company focus, and ongoing rules retrieved on every follow-up turn.
            </p>

            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
              <input
                type="text"
                placeholder="Add working context note (e.g. Focus on Q3 results for RELIANCE)..."
                value={newWorkingNote}
                onChange={(e) => setNewWorkingNote(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void createWorkingItem()}
                style={{ ...inputFieldStyle, flex: '1 1 220px' }}
              />
              <button type="button" className="btn btn-primary" onClick={() => void createWorkingItem()}>
                <Plus size={14} />
                <span>Add Context</span>
              </button>
            </div>

            {workingMemories.length === 0 ? (
              <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.82rem' }}>
                No active working session memory yet. Ask a stock question in chat or add one above.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                {workingMemories.map((mem) => (
                  <div key={mem.id} style={subItemStyle}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                      <span style={{ fontSize: '0.68rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--accent)' }}>
                        {mem.eventType || 'working_session'}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <span style={{ fontSize: '0.65rem', color: 'var(--text-muted)' }}>
                          {new Date(mem.updatedAt).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })}
                        </span>
                        <button
                          type="button"
                          onClick={() => void deleteWorkingItem(mem.id)}
                          title="Delete context memory"
                          style={{ background: 'transparent', border: 'none', color: 'var(--negative)', cursor: 'pointer', padding: '0.15rem' }}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                    <div style={{ fontSize: '0.84rem', color: 'var(--text-primary)', lineHeight: 1.5 }}>{mem.summary}</div>
                    {mem.entities && mem.entities.length > 0 && (
                      <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginTop: '0.2rem' }}>
                        {mem.entities.map((ent) => (
                          <span
                            key={ent}
                            style={{
                              fontSize: '0.65rem',
                              padding: '0.12rem 0.45rem',
                              borderRadius: '4px',
                              background: 'var(--accent-dim)',
                              color: 'var(--text-accent)',
                              border: '1px solid var(--border-default)',
                            }}
                          >
                            {ent}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── TAB 2: EPISODIC MEMORY ─────────────────────────────────── */}
      {activeTab === 'episodic' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap' }}>
            <div style={{ position: 'relative', flex: '1 1 220px' }}>
              <input
                type="text"
                placeholder="Search research episodes (e.g. GAIL, debt, comparison)..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void loadEpisodes()}
                style={{ ...inputFieldStyle, paddingLeft: '2.2rem' }}
              />
              <Search size={14} style={{ position: 'absolute', left: '0.75rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            </div>

            <select
              value={episodeTypeFilter}
              onChange={(e) => setEpisodeTypeFilter(e.target.value)}
              style={{ ...inputFieldStyle, width: 'auto', minWidth: '150px' }}
            >
              <option value="all">All Event Types</option>
              <option value="company_research">Company Research</option>
              <option value="investment_decision">Investment Decisions</option>
              <option value="stock_comparison">Stock Comparisons</option>
              <option value="portfolio_analysis">Portfolio Analyses</option>
              <option value="document_analysis">Document Analyses</option>
            </select>

            <button type="button" className="btn btn-secondary" onClick={() => void loadEpisodes()} style={{ fontSize: '0.78rem', padding: '0.55rem 0.85rem' }}>
              Filter
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            {episodes.length === 0 ? (
              <div className="card" style={{ ...cardSurfaceStyle, padding: '2.25rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.82rem' }}>
                No episodic interaction memories found. Research companies in chat to build your device timeline.
              </div>
            ) : (
              episodes.map((ep) => (
                <div key={ep.id} className="card" style={{ ...cardSurfaceStyle, display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.25rem' }}>
                        <span
                          style={{
                            fontSize: '0.64rem',
                            fontWeight: 700,
                            padding: '0.15rem 0.45rem',
                            borderRadius: '4px',
                            background: 'var(--accent-dim)',
                            color: 'var(--text-accent)',
                            textTransform: 'uppercase',
                          }}
                        >
                          {ep.eventType.replace(/_/g, ' ')}
                        </span>
                        <strong style={{ fontSize: '0.88rem', color: 'var(--text-primary)' }}>{ep.title}</strong>
                      </div>
                      <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                        <Calendar size={11} />
                        <span>{new Date(ep.eventTimestamp).toLocaleDateString('en-IN', { dateStyle: 'medium' })}</span>
                        <span>·</span>
                        <span>Confidence: {Math.round(ep.confidence * 100)}%</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => void deleteEpisodeItem(ep.id)}
                      title="Delete episode"
                      style={{ background: 'transparent', border: 'none', color: 'var(--negative)', cursor: 'pointer', padding: '0.2rem' }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>

                  <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.45 }}>
                    {ep.summary}
                  </p>

                  {ep.entities.length > 0 && (
                    <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                      {ep.entities.map((t) => (
                        <span
                          key={t}
                          style={{
                            fontSize: '0.62rem',
                            padding: '0.1rem 0.4rem',
                            borderRadius: '4px',
                            background: 'var(--bg-elevated)',
                            color: 'var(--text-secondary)',
                            border: '1px solid var(--border-subtle)',
                          }}
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* ── TAB 3: LONG-TERM MEMORY ─────────────────────────────────── */}
      {activeTab === 'long_term' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
          <div className="card" style={cardSurfaceStyle}>
            <h3 style={{ fontSize: '0.92rem', fontWeight: 700, margin: '0 0 0.85rem 0', display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--text-primary)' }}>
              <Plus size={16} style={{ color: 'var(--accent)' }} />
              <span>Record Durable Long-Term Knowledge</span>
            </h3>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.65rem', marginBottom: '0.65rem' }}>
              <select
                value={newLtmCategory}
                onChange={(e) => setNewLtmCategory(e.target.value as 'semantic' | 'procedural' | 'preference' | 'project')}
                style={inputFieldStyle}
              >
                <option value="preference">Preference</option>
                <option value="procedural">Procedural</option>
                <option value="semantic">Semantic Fact</option>
                <option value="project">Project Note</option>
              </select>

              <input
                type="text"
                placeholder="Title (e.g. Preferred Valuation Metric)..."
                value={newLtmTitle}
                onChange={(e) => setNewLtmTitle(e.target.value)}
                style={inputFieldStyle}
              />
            </div>

            <textarea
              placeholder="Value / Rule (e.g. Always prioritize low debt-to-equity and ROCE above 18%)..."
              value={newLtmValue}
              onChange={(e) => setNewLtmValue(e.target.value)}
              rows={2}
              style={{ ...inputFieldStyle, marginBottom: '0.75rem', resize: 'vertical' }}
            />

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-primary" onClick={() => void createLongTermItem()} style={{ fontSize: '0.78rem', padding: '0.5rem 1rem' }}>
                Save Knowledge Record
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            {(['all', 'preference', 'procedural', 'semantic', 'project'] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setLtmCategoryFilter(cat)}
                style={{
                  padding: '0.35rem 0.8rem',
                  borderRadius: '20px',
                  border: ltmCategoryFilter === cat ? '1px solid var(--accent)' : '1px solid var(--border-default)',
                  background: ltmCategoryFilter === cat ? 'var(--accent-dim)' : 'var(--bg-card)',
                  color: ltmCategoryFilter === cat ? 'var(--text-accent)' : 'var(--text-muted)',
                  fontSize: '0.74rem',
                  textTransform: 'capitalize',
                  cursor: 'pointer',
                }}
              >
                {cat}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            {ltmList.length === 0 ? (
              <div className="card" style={{ ...cardSurfaceStyle, padding: '2.25rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.82rem' }}>
                No long-term knowledge records yet. Add one above or tell Jaro AI &quot;Remember that...&quot; in chat.
              </div>
            ) : (
              ltmList.map((m) => (
                <div key={m.id} className="card" style={{ ...cardSurfaceStyle, display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <span
                        style={{
                          fontSize: '0.64rem',
                          fontWeight: 700,
                          padding: '0.15rem 0.45rem',
                          borderRadius: '4px',
                          background: 'var(--accent-dim)',
                          color: 'var(--text-accent)',
                          textTransform: 'uppercase',
                        }}
                      >
                        {m.category}
                      </span>
                      <strong style={{ fontSize: '0.86rem', color: 'var(--text-primary)' }}>{m.title}</strong>
                      {m.version > 1 && <span style={{ fontSize: '0.65rem', color: 'var(--text-muted)' }}>v{m.version}</span>}
                    </div>

                    <button
                      type="button"
                      onClick={() => void deleteLongTermItem(m.id)}
                      title="Delete record"
                      style={{ background: 'transparent', border: 'none', color: 'var(--negative)', cursor: 'pointer', padding: '0.2rem' }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>

                  <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>{m.value}</p>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* ── TAB 4: DOCUMENT KNOWLEDGE BASE (RAG) ────────────────────── */}
      {activeTab === 'documents' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
          <div className="card" style={cardSurfaceStyle}>
            <h3 style={{ fontSize: '0.92rem', fontWeight: 700, margin: '0 0 0.5rem 0', display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--text-primary)' }}>
              <Upload size={16} style={{ color: 'var(--accent)' }} />
              <span>Upload Financial Documents (PDF, DOCX, XLSX, CSV, TXT)</span>
            </h3>
            <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', margin: '0 0 1rem 0' }}>
              Documents are parsed, chunked, and saved into your device&apos;s IndexedDB for AI retrieval during research.
            </p>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.75rem', alignItems: 'end' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>
                  Document Category
                </label>
                <select value={uploadCategory} onChange={(e) => setUploadCategory(e.target.value)} style={inputFieldStyle}>
                  <option value="annual_report">Annual Report</option>
                  <option value="quarterly_results">Quarterly Results / Statements</option>
                  <option value="investor_presentation">Investor Presentation</option>
                  <option value="research">Research / Equity Report</option>
                  <option value="reference">Reference / Internal Note</option>
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>
                  Reporting Period (Optional)
                </label>
                <input
                  type="text"
                  placeholder="e.g. FY2025, Q2 FY26"
                  value={uploadPeriod}
                  onChange={(e) => setUploadPeriod(e.target.value)}
                  style={inputFieldStyle}
                />
              </div>

              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.docx,.doc,.xlsx,.xls,.csv,.txt,.md,.html,.json"
                  onChange={handleFileUpload}
                  style={{ display: 'none' }}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isUploading}
                  style={{ width: '100%', fontSize: '0.78rem', padding: '0.58rem 1rem', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.4rem' }}
                >
                  <Upload size={14} className={isUploading ? 'animate-spin' : ''} />
                  <span>{isUploading ? 'Indexing...' : 'Choose File'}</span>
                </button>
              </div>
            </div>
          </div>

          <div className="card" style={cardSurfaceStyle}>
            <h4 style={{ fontSize: '0.86rem', fontWeight: 700, margin: '0 0 0.55rem 0', color: 'var(--text-primary)' }}>
              Test Hybrid Document Retrieval
            </h4>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <input
                type="text"
                placeholder="Search your uploaded documents (e.g. FY2025 revenue, operating margin)..."
                value={docSearchQuery}
                onChange={(e) => setDocSearchQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void runDocSearch()}
                style={{ ...inputFieldStyle, flex: '1 1 220px' }}
              />
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void runDocSearch()}
                disabled={isSearchingDocs}
                style={{ fontSize: '0.78rem', padding: '0.5rem 0.9rem' }}
              >
                {isSearchingDocs ? 'Searching...' : 'Search'}
              </button>
            </div>

            {searchedChunks.length > 0 && (
              <div style={{ marginTop: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <span style={{ fontSize: '0.72rem', color: 'var(--accent)', fontWeight: 700 }}>
                  Top {searchedChunks.length} Matched Chunks:
                </span>
                {searchedChunks.map((chunk, idx) => (
                  <div key={idx} style={subItemStyle}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.68rem', color: 'var(--text-accent)', marginBottom: '0.2rem' }}>
                      <span>
                        {chunk.documentTitle} {chunk.pageNumber ? `· Page ${chunk.pageNumber}` : ''} {chunk.sectionTitle ? `· ${chunk.sectionTitle}` : ''}
                      </span>
                      <span>Score: {(chunk.score * 100).toFixed(0)}%</span>
                    </div>
                    <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', margin: 0, whiteSpace: 'pre-wrap', lineHeight: 1.45 }}>
                      {chunk.content}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card" style={cardSurfaceStyle}>
            <h3 style={{ fontSize: '0.92rem', fontWeight: 700, margin: '0 0 0.85rem 0', color: 'var(--text-primary)' }}>
              Indexed Documents ({documents.length})
            </h3>

            {documents.length === 0 ? (
              <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.82rem' }}>
                No documents stored on this device. Upload an annual report, financial statement, or research note above.
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--border-default)', textAlign: 'left', color: 'var(--text-muted)' }}>
                      <th style={{ padding: '0.6rem 0.5rem' }}>Document</th>
                      <th style={{ padding: '0.6rem 0.5rem' }}>Category</th>
                      <th style={{ padding: '0.6rem 0.5rem' }}>Period</th>
                      <th style={{ padding: '0.6rem 0.5rem' }}>Pages / Chunks</th>
                      <th style={{ padding: '0.6rem 0.5rem' }}>Status</th>
                      <th style={{ padding: '0.6rem 0.5rem', textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {documents.map((doc) => (
                      <tr key={doc.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                        <td style={{ padding: '0.65rem 0.5rem' }}>
                          <strong style={{ display: 'block', color: 'var(--text-primary)' }}>{doc.title}</strong>
                          <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>{doc.fileName}</span>
                        </td>
                        <td style={{ padding: '0.65rem 0.5rem', textTransform: 'capitalize', color: 'var(--text-secondary)' }}>
                          {doc.documentCategory.replace(/_/g, ' ')}
                        </td>
                        <td style={{ padding: '0.65rem 0.5rem', color: 'var(--text-secondary)' }}>
                          {doc.reportingPeriod || '—'}
                        </td>
                        <td style={{ padding: '0.65rem 0.5rem', color: 'var(--text-secondary)' }}>
                          {doc.pageCount ? `${doc.pageCount} p.` : '—'} / {doc.chunkCount ?? 0} chunks
                        </td>
                        <td style={{ padding: '0.65rem 0.5rem' }}>
                          <span
                            style={{
                              fontSize: '0.64rem',
                              fontWeight: 700,
                              padding: '0.15rem 0.45rem',
                              borderRadius: '4px',
                              background: 'var(--positive-dim)',
                              color: 'var(--positive)',
                              textTransform: 'uppercase',
                            }}
                          >
                            {doc.ingestionStatus}
                          </span>
                        </td>
                        <td style={{ padding: '0.65rem 0.5rem', textAlign: 'right' }}>
                          <button
                            type="button"
                            onClick={() => void deleteDocItem(doc.id)}
                            title="Delete document"
                            style={{ background: 'transparent', border: 'none', color: 'var(--negative)', cursor: 'pointer', padding: '0.2rem' }}
                          >
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
