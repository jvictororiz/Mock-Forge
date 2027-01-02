import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../hooks/useI18n';
import { emitEvidenceDeepLink } from '../utils/evidenceBus';
import {
  LOGCAT_LEVEL_ORDER,
  extractAnalyticsEvent,
  type AnalyticsEvent,
  type LogcatEntry,
  type LogcatLevel,
} from '../../shared/logcat';

const MAX_ENTRIES = 5000;
// Entries are immutable and retained across batches, so cache the
// analytics extraction per entry instead of rescanning all 5000 on
// every 120ms batch (~17ms of regex/JSON work per batch at capacity).
const analyticsCache = new WeakMap<LogcatEntry, AnalyticsEvent | null>();
const MAX_RENDERED = 600;
const DEEP_LINK_HISTORY_KEY = 'mockforge.deepLinkHistory';
const SAVED_DEEP_LINKS_KEY = 'mockforge.savedDeepLinks';

interface SavedDeepLink {
  id: string;
  uri: string;
}

function readSavedDeepLinks(): SavedDeepLink[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(SAVED_DEEP_LINKS_KEY) ?? 'null') as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (v): v is SavedDeepLink =>
          !!v && typeof v === 'object' && typeof (v as SavedDeepLink).id === 'string'
          && typeof (v as SavedDeepLink).uri === 'string',
      );
    }
  } catch {
    // fall through to history migration
  }
  return readDeepLinkHistory().map((uri, index) => ({ id: `history-${index}`, uri }));
}

function persistSavedDeepLinks(links: SavedDeepLink[]): void {
  try {
    localStorage.setItem(SAVED_DEEP_LINKS_KEY, JSON.stringify(links));
  } catch {
    // persistence is best-effort
  }
}

const LEVEL_COLORS: Record<LogcatLevel, string> = {
  V: '#8b949e',
  D: '#79c0ff',
  I: '#3fb950',
  W: '#d29922',
  E: '#f85149',
  F: '#ff7b72',
  S: '#8b949e',
};

type ViewMode = 'log' | 'analytics';

function readDeepLinkHistory(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(DEEP_LINK_HISTORY_KEY) ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function LogcatPanel({ deviceId }: { deviceId: string }) {
  const { t } = useI18n();
  const [entries, setEntries] = useState<LogcatEntry[]>([]);
  const [paused, setPaused] = useState(false);
  const [search, setSearch] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [minLevel, setMinLevel] = useState<LogcatLevel>('V');
  const [view, setView] = useState<ViewMode>('log');
  const [deepLink, setDeepLink] = useState('');
  const [savedLinks, setSavedLinks] = useState<SavedDeepLink[]>(readSavedDeepLinks);
  const [editingLinkId, setEditingLinkId] = useState<string | null>(null);
  const [linksCollapsed, setLinksCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('mockforge.deepLinksCollapsed') === '1';
    } catch {
      return false;
    }
  });
  const toggleLinksCollapsed = () => {
    setLinksCollapsed((prev) => {
      try {
        localStorage.setItem('mockforge.deepLinksCollapsed', prev ? '0' : '1');
      } catch {
        // persistence is best-effort
      }
      return !prev;
    });
  };
  const [deepLinkError, setDeepLinkError] = useState<string | null>(null);
  const pausedRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    setEntries([]);
    const unsubscribe = window.mockforge.logcat.onEntries((batch) => {
      if (pausedRef.current) return;
      setEntries((prev) => {
        const next = prev.length + batch.length > MAX_ENTRIES
          ? [...prev.slice(prev.length + batch.length - MAX_ENTRIES), ...batch]
          : [...prev, ...batch];
        return next;
      });
    });
    void window.mockforge.logcat.start(deviceId);
    return () => {
      unsubscribe();
      void window.mockforge.logcat.stop();
    };
  }, [deviceId]);

  const analyticsEvents = useMemo<AnalyticsEvent[]>(() => {
    const events: AnalyticsEvent[] = [];
    for (const entry of entries) {
      let event = analyticsCache.get(entry);
      if (event === undefined) {
        event = extractAnalyticsEvent(entry);
        analyticsCache.set(entry, event);
      }
      if (event) events.push(event);
    }
    return events;
  }, [entries]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const tagNeedle = tagFilter.trim().toLowerCase();
    const min = LOGCAT_LEVEL_ORDER[minLevel];
    return entries.filter((entry) => {
      if (LOGCAT_LEVEL_ORDER[entry.level] < min) return false;
      if (tagNeedle && !entry.tag.toLowerCase().includes(tagNeedle)) return false;
      if (needle && !`${entry.tag} ${entry.message}`.toLowerCase().includes(needle)) return false;
      return true;
    });
  }, [entries, search, tagFilter, minLevel]);

  const visibleAnalytics = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return analyticsEvents;
    return analyticsEvents.filter((event) =>
      `${event.source} ${event.name} ${JSON.stringify(event.params)}`.toLowerCase().includes(needle),
    );
  }, [analyticsEvents, search]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottomRef.current && !paused) {
      el.scrollTop = el.scrollHeight;
    }
  }, [filtered, visibleAnalytics, paused, view]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  const openDeepLinkUri = async (uri: string) => {
    const trimmed = uri.trim();
    if (!trimmed) return;
    setDeepLinkError(null);
    const result = await window.mockforge.adb.openDeepLink(deviceId, trimmed);
    if (!result.success) {
      setDeepLinkError(result.error || t.mirror.deepLinkFailed);
    } else {
      emitEvidenceDeepLink(trimmed);
    }
  };

  const saveDeepLink = () => {
    const uri = deepLink.trim();
    if (!uri) return;
    let next: SavedDeepLink[];
    if (editingLinkId) {
      next = savedLinks.map((link) => (link.id === editingLinkId ? { ...link, uri } : link));
      setEditingLinkId(null);
    } else if (savedLinks.some((link) => link.uri === uri)) {
      return;
    } else {
      next = [...savedLinks, { id: `${Date.now()}`, uri }];
    }
    setSavedLinks(next);
    persistSavedDeepLinks(next);
  };

  const editSavedLink = (link: SavedDeepLink) => {
    setEditingLinkId(link.id);
    setDeepLink(link.uri);
  };

  const removeSavedLink = (id: string) => {
    const next = savedLinks.filter((link) => link.id !== id);
    setSavedLinks(next);
    persistSavedDeepLinks(next);
    if (editingLinkId === id) setEditingLinkId(null);
  };

  const rendered = filtered.slice(-MAX_RENDERED);

  return (
    <div style={styles.panel}>
      <div style={styles.deepLinkRow}>
        <input
          style={styles.deepLinkInput}
          value={deepLink}
          onChange={(e) => setDeepLink(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void openDeepLinkUri(deepLink);
          }}
          placeholder={t.mirror.deepLinkPlaceholder}
          spellCheck={false}
        />
        <button type="button" style={styles.primaryButton} onClick={() => void openDeepLinkUri(deepLink)}>
          {t.mirror.deepLinkOpen}
        </button>
        <button type="button" style={styles.toolButton} onClick={saveDeepLink}>
          {t.mirror.deepLinkSave}
        </button>
      </div>
      {savedLinks.length > 0 ? (
        <div style={styles.savedLinks}>
          <button type="button" style={styles.savedToggle} onClick={toggleLinksCollapsed}>
            <span>{linksCollapsed ? '▸' : '▾'}</span>
            <span style={styles.savedTitle}>
              {t.mirror.deepLinkSaved} ({savedLinks.length})
            </span>
          </button>
          {linksCollapsed ? null : savedLinks.map((link) => (
            <div key={link.id} style={styles.savedRow}>
              <button
                type="button"
                style={styles.savedUri}
                title={link.uri}
                onClick={() => void openDeepLinkUri(link.uri)}
              >
                <span style={styles.savedPlay}>▶</span>
                <span style={styles.savedUriText}>{link.uri}</span>
              </button>
              <button
                type="button"
                style={styles.savedAction}
                title={t.mirror.deepLinkEdit}
                onClick={() => editSavedLink(link)}
              >
                ✎
              </button>
              <button
                type="button"
                style={styles.savedAction}
                title={t.mirror.deepLinkRemove}
                onClick={() => removeSavedLink(link.id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {deepLinkError ? <div style={styles.error}>{deepLinkError}</div> : null}

      <div style={styles.toolbar}>
        <div style={styles.viewToggle}>
          <button
            type="button"
            style={{ ...styles.toggleButton, ...(view === 'log' ? styles.toggleActive : {}) }}
            onClick={() => setView('log')}
          >
            {t.mirror.tabLogcat}
          </button>
          <button
            type="button"
            style={{ ...styles.toggleButton, ...(view === 'analytics' ? styles.toggleActive : {}) }}
            onClick={() => setView('analytics')}
          >
            {t.mirror.logcatAnalytics}
            {analyticsEvents.length > 0 ? ` (${analyticsEvents.length})` : ''}
          </button>
        </div>
        <input
          style={styles.searchInput}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t.mirror.logcatSearch}
          spellCheck={false}
        />
      </div>
      {view === 'log' ? (
        <div style={styles.toolbar}>
          <input
            style={styles.tagInput}
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
            placeholder={t.mirror.logcatTagFilter}
            spellCheck={false}
          />
          <select
            style={styles.levelSelect}
            value={minLevel}
            onChange={(e) => setMinLevel(e.target.value as LogcatLevel)}
          >
            <option value="V">{t.mirror.logcatAllLevels}</option>
            <option value="D">Debug+</option>
            <option value="I">Info+</option>
            <option value="W">Warn+</option>
            <option value="E">Error+</option>
          </select>
          <button type="button" style={styles.toolButton} onClick={() => setPaused((p) => !p)}>
            {paused ? t.mirror.logcatResume : t.mirror.logcatPause}
          </button>
          <button type="button" style={styles.toolButton} onClick={() => setEntries([])}>
            {t.mirror.logcatClear}
          </button>
          <span style={styles.count}>{filtered.length}</span>
        </div>
      ) : null}

      <div ref={scrollRef} style={styles.scroll} onScroll={onScroll}>
        {view === 'log' ? (
          rendered.length === 0 ? (
            <div style={styles.empty}>{t.mirror.logcatEmpty}</div>
          ) : (
            rendered.map((entry) => (
              <div key={entry.id} style={styles.row} title={entry.raw}>
                <span style={styles.time}>{entry.time}</span>
                <span style={{ ...styles.level, color: LEVEL_COLORS[entry.level] }}>
                  {entry.level}
                </span>
                <span style={styles.tag}>{entry.tag}</span>
                <span style={styles.message}>{entry.message}</span>
              </div>
            ))
          )
        ) : visibleAnalytics.length === 0 ? (
          <div style={styles.empty}>{t.mirror.logcatNoAnalytics}</div>
        ) : (
          visibleAnalytics.slice(-MAX_RENDERED).map((event) => (
            <div key={event.entryId} style={styles.eventCard} title={event.raw}>
              <div style={styles.eventHeader}>
                <span style={styles.eventName}>{event.name}</span>
                <span style={styles.eventSource}>{event.source}</span>
                <span style={styles.time}>{event.time}</span>
              </div>
              {Object.keys(event.params).length > 0 ? (
                <div style={styles.params}>
                  {Object.entries(event.params).map(([key, value]) => (
                    <span key={key} style={styles.param}>
                      <span style={styles.paramKey}>{key}</span>={value}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  panel: {
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    minHeight: 0,
    background: '#0d1117',
  },
  deepLinkRow: {
    display: 'flex',
    gap: '6px',
    padding: '8px 10px 0',
  },
  deepLinkInput: {
    flex: 1,
    minWidth: 0,
    padding: '6px 8px',
    fontSize: '12px',
    fontFamily: 'var(--font-mono)',
    background: 'var(--bg-secondary)',
    color: 'var(--text-primary)',
    border: '1px solid var(--border)',
    borderRadius: '4px',
  },
  primaryButton: {
    padding: '6px 12px',
    background: 'var(--accent)',
    color: '#fff',
    border: 'none',
    borderRadius: '4px',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
    flexShrink: 0,
  },
  savedLinks: {
    padding: '6px 10px 0',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    maxHeight: '150px',
    overflowY: 'auto',
  },
  savedToggle: {
    display: 'flex',
    alignItems: 'center',
    gap: '4px',
    padding: '2px 0',
    fontSize: '10px',
    color: 'var(--text-muted)',
    background: 'transparent',
    border: 'none',
    cursor: 'pointer',
    textAlign: 'left',
  },
  savedTitle: {
    fontSize: '10px',
    fontWeight: 600,
    color: 'var(--text-muted)',
    textTransform: 'uppercase',
    letterSpacing: '0.5px',
  },
  savedRow: {
    display: 'flex',
    alignItems: 'stretch',
    gap: '2px',
    background: 'var(--bg-secondary)',
    border: '1px solid var(--border)',
    borderRadius: '8px',
    padding: '2px 4px 2px 2px',
  },
  savedUri: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    textAlign: 'left',
    padding: '6px 8px',
    fontSize: '11px',
    fontFamily: 'var(--font-mono)',
    color: '#79c0ff',
    background: 'transparent',
    border: 'none',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  savedPlay: {
    flexShrink: 0,
    width: '18px',
    height: '18px',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: '8px',
    color: '#0d1117',
    background: 'var(--accent, #3fb68b)',
    borderRadius: '50%',
  },
  savedUriText: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  savedAction: {
    padding: '2px 6px',
    fontSize: '12px',
    color: 'var(--text-muted)',
    background: 'transparent',
    border: 'none',
    borderRadius: '4px',
    cursor: 'pointer',
    flexShrink: 0,
  },
  error: {
    padding: '6px 10px 0',
    fontSize: '11px',
    color: '#f85149',
    wordBreak: 'break-word',
  },
  toolbar: {
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    padding: '8px 10px 0',
  },
  viewToggle: {
    display: 'flex',
    border: '1px solid var(--border)',
    borderRadius: '4px',
    overflow: 'hidden',
    flexShrink: 0,
  },
  toggleButton: {
    padding: '5px 10px',
    fontSize: '11px',
    background: 'var(--bg-secondary)',
    color: 'var(--text-muted)',
    border: 'none',
    cursor: 'pointer',
  },
  toggleActive: {
    background: 'var(--accent)',
    color: '#fff',
    fontWeight: 600,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    padding: '5px 8px',
    fontSize: '12px',
    background: 'var(--bg-secondary)',
    color: 'var(--text-primary)',
    border: '1px solid var(--border)',
    borderRadius: '4px',
  },
  tagInput: {
    width: '90px',
    padding: '5px 8px',
    fontSize: '12px',
    background: 'var(--bg-secondary)',
    color: 'var(--text-primary)',
    border: '1px solid var(--border)',
    borderRadius: '4px',
  },
  levelSelect: {
    padding: '5px 4px',
    fontSize: '11px',
    background: 'var(--bg-secondary)',
    color: 'var(--text-primary)',
    border: '1px solid var(--border)',
    borderRadius: '4px',
  },
  toolButton: {
    padding: '5px 8px',
    fontSize: '11px',
    background: 'var(--bg-secondary)',
    color: 'var(--text-muted)',
    border: '1px solid var(--border)',
    borderRadius: '4px',
    cursor: 'pointer',
    flexShrink: 0,
  },
  count: {
    fontSize: '11px',
    color: 'var(--text-muted)',
    marginLeft: 'auto',
  },
  scroll: {
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    padding: '8px 10px',
    marginTop: '8px',
    fontFamily: 'var(--font-mono)',
    fontSize: '11px',
    lineHeight: 1.5,
  },
  empty: {
    padding: '16px',
    textAlign: 'center',
    color: '#8b949e',
    fontSize: '12px',
    lineHeight: 1.5,
    fontFamily: 'inherit',
  },
  row: {
    display: 'flex',
    gap: '6px',
    alignItems: 'baseline',
    padding: '1px 0',
    color: '#e6edf3',
  },
  time: {
    color: '#8b949e',
    flexShrink: 0,
    fontSize: '10px',
  },
  level: {
    flexShrink: 0,
    fontWeight: 700,
    width: '10px',
    textAlign: 'center',
  },
  tag: {
    color: '#d2a8ff',
    flexShrink: 0,
    maxWidth: '110px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  message: {
    wordBreak: 'break-word',
    whiteSpace: 'pre-wrap',
    minWidth: 0,
  },
  eventCard: {
    border: '1px solid #30363d',
    borderRadius: '6px',
    padding: '8px 10px',
    marginBottom: '6px',
    background: '#161b22',
  },
  eventHeader: {
    display: 'flex',
    gap: '8px',
    alignItems: 'baseline',
  },
  eventName: {
    color: '#e6edf3',
    fontWeight: 700,
    fontSize: '12px',
    wordBreak: 'break-word',
  },
  eventSource: {
    color: '#3fb950',
    fontSize: '10px',
    border: '1px solid #238636',
    borderRadius: '8px',
    padding: '0 6px',
    flexShrink: 0,
  },
  params: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '4px 10px',
    marginTop: '6px',
  },
  param: {
    color: '#e6edf3',
    wordBreak: 'break-word',
  },
  paramKey: {
    color: '#79c0ff',
  },
};
