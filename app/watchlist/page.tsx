'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, BookMarked, Plus, Search, Trash2 } from 'lucide-react';
import type { WatchlistItem } from '@/types/research';
import { formatRelativeTime } from '@/lib/formatting/numbers';
import { ensureSignedSession, memoryAuthorization } from '@/lib/memory/client';
import {
  addLocalWatchlistItem,
  listLocalWatchlist,
  mergeServerWatchlist,
  removeLocalWatchlistItem,
} from '@/lib/local-db/store';

export default function WatchlistPage() {
  const [watchlist, setWatchlist] = useState<WatchlistItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [removing, setRemoving] = useState<string | null>(null);
  const [tickerInput, setTickerInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [exchangeInput, setExchangeInput] = useState<'NSE' | 'BSE'>('NSE');
  const [adding, setAdding] = useState(false);
  const router = useRouter();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const localItems = await listLocalWatchlist();
        if (!cancelled && localItems.length > 0) {
          setWatchlist(localItems);
          setLoading(false);
        }
        const token = await ensureSignedSession().catch(() => '');
        if (token) {
          const response = await fetch('/api/watchlist', {
            headers: memoryAuthorization(token),
            cache: 'no-store',
          });
          if (response.ok) {
            const data = await response.json();
            const serverList = Array.isArray(data.watchlist) ? (data.watchlist as WatchlistItem[]) : [];
            const merged = await mergeServerWatchlist(serverList);
            if (!cancelled) setWatchlist(merged);
          }
        }
      } catch {
        // Keep local watchlist if server fetch fails
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleQuickAdd = async (event: FormEvent) => {
    event.preventDefault();
    const ticker = tickerInput.trim().toUpperCase();
    if (!ticker || adding) return;
    setAdding(true);
    const companyName = nameInput.trim() || ticker;
    try {
      await addLocalWatchlistItem({
        name: companyName,
        ticker,
        exchange: exchangeInput,
      });
      setWatchlist(await listLocalWatchlist());
      setTickerInput('');
      setNameInput('');
      const token = await ensureSignedSession().catch(() => '');
      if (token) {
        await fetch('/api/watchlist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...memoryAuthorization(token) },
          body: JSON.stringify({
            company: { name: companyName, ticker, exchange: exchangeInput },
          }),
        }).catch(() => null);
      }
    } finally {
      setAdding(false);
    }
  };

  const handleRemove = async (item: WatchlistItem) => {
    setRemoving(item.id);
    try {
      await removeLocalWatchlistItem(item.id);
      setWatchlist((previous) => previous.filter((entry) => entry.id !== item.id));
      const token = await ensureSignedSession().catch(() => '');
      if (token) {
        await fetch(`/api/watchlist/${encodeURIComponent(item.id)}`, {
          method: 'DELETE',
          headers: memoryAuthorization(token),
        }).catch(() => null);
      }
    } catch {
      /* ignore */
    } finally {
      setRemoving(null);
    }
  };

  return (
    <div className="page-container section-page">
      <header className="section-page-header">
        <span className="section-eyebrow">Research workspace</span>
        <h1>Watchlist</h1>
        <p>Companies saved on this device for quick access, monitoring and follow-up research.</p>
      </header>

      <form
        onSubmit={handleQuickAdd}
        className="card"
        style={{
          padding: '0.85rem 1rem',
          marginBottom: '1rem',
          display: 'flex',
          flexWrap: 'wrap',
          gap: '0.55rem',
          alignItems: 'center',
        }}
      >
        <input
          type="text"
          value={tickerInput}
          onChange={(e) => setTickerInput(e.target.value.toUpperCase())}
          placeholder="Ticker (e.g. RELIANCE, TCS)"
          maxLength={24}
          className="input"
          style={{ flex: '1 1 140px', minWidth: '130px' }}
          required
        />
        <input
          type="text"
          value={nameInput}
          onChange={(e) => setNameInput(e.target.value)}
          placeholder="Company name (optional)"
          maxLength={80}
          className="input"
          style={{ flex: '2 1 180px', minWidth: '150px' }}
        />
        <select
          value={exchangeInput}
          onChange={(e) => setExchangeInput(e.target.value === 'BSE' ? 'BSE' : 'NSE')}
          className="input"
          style={{ width: '92px' }}
          aria-label="Exchange"
        >
          <option value="NSE">NSE</option>
          <option value="BSE">BSE</option>
        </select>
        <button className="btn-primary" type="submit" disabled={adding || !tickerInput.trim()}>
          <Plus size={14} />
          <span>Add</span>
        </button>
      </form>

      {loading ? (
        <WatchlistSkeleton />
      ) : watchlist.length === 0 ? (
        <EmptyState />
      ) : (
        <div className="card watchlist-table-card">
          <div className="watchlist-table-header">
            {['Company', 'Exchange', 'Last research', 'Actions'].map((heading) => (
              <span key={heading}>{heading}</span>
            ))}
          </div>
          {watchlist.map((item) => (
            <WatchlistRow
              item={item}
              key={item.id}
              onRemove={() => handleRemove(item)}
              onResearch={() => router.push(`/?q=${encodeURIComponent(item.ticker)}`)}
              removing={removing === item.id}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function WatchlistRow({
  item,
  removing,
  onRemove,
  onResearch,
}: {
  item: WatchlistItem;
  removing: boolean;
  onRemove: () => void;
  onResearch: () => void;
}) {
  return (
    <div className="watchlist-row">
      <div className="watchlist-company">
        <p>{item.companyName}</p>
        <span className="ticker-badge">{item.ticker}</span>
      </div>
      <div className="watchlist-exchange">
        <span className="badge-neutral">{item.exchange}</span>
      </div>
      <div className="watchlist-research-date">
        <p>{item.lastResearch ? formatRelativeTime(item.lastResearch) : 'Saved locally'}</p>
      </div>
      <div className="watchlist-actions">
        <button
          aria-label={`Research ${item.companyName}`}
          className="icon-button"
          onClick={onResearch}
          title="Research this company"
          type="button"
        >
          <Search size={16} />
        </button>
        <button
          aria-label={`Remove ${item.companyName} from watchlist`}
          className="icon-button danger"
          disabled={removing}
          onClick={onRemove}
          title="Remove from watchlist"
          type="button"
        >
          <Trash2 size={16} />
        </button>
      </div>
    </div>
  );
}

function EmptyState() {
  return (
    <div className="card empty-state">
      <span className="empty-state-icon">
        <BookMarked size={22} strokeWidth={2} />
      </span>
      <h2>Build your research watchlist</h2>
      <p>Save a company above or from any research result to return to it quickly on this device.</p>
      <Link className="btn-primary" href="/">
        <Search size={15} />
        <span>Research a company</span>
        <ArrowRight size={14} />
      </Link>
    </div>
  );
}

function WatchlistSkeleton() {
  return (
    <div aria-label="Loading watchlist" className="card list-skeleton">
      {[1, 2, 3].map((item) => (
        <div key={item}>
          <span className="skeleton" />
          <span className="skeleton" />
          <span className="skeleton" />
        </div>
      ))}
    </div>
  );
}
