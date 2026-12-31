import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../hooks/useI18n';
import { showToast } from '../utils/notify';
import {
  compareEvidenceTimelines,
  formatRelativeTime,
  type EvidenceEvent,
  type EvidenceMeta,
  type EvidenceRecord,
} from '../../shared/evidence';

const KIND_COLORS: Record<EvidenceEvent['kind'], string> = {
  analytics: '#c084fc',
  endpoint: '#4da3ff',
  error: '#ff6b64',
  deeplink: '#ffb86b',
};
const KIND_TINTS: Record<EvidenceEvent['kind'], string> = {
  analytics: 'rgba(192,132,252,0.045)',
  endpoint: 'rgba(77,163,255,0.04)',
  error: 'rgba(255,107,100,0.045)',
  deeplink: 'rgba(255,184,107,0.045)',
};
const METHOD_COLORS: Record<string, string> = {
  GET: '#4da3ff', POST: '#3fb950', PUT: '#ffb86b', PATCH: '#ffb86b', DELETE: '#ff6b64',
};

function statusColor(status?: number): string {
  if (status == null || status === 0) return '#ff6b64';
  if (status < 300) return '#3fb950';
  if (status < 400) return '#4da3ff';
  if (status < 500) return '#ffb86b';
  return '#ff6b64';
}

function videoUrl(id: string): string {
  return `mockforge-evidence://${id}/video`;
}

function TimelineList({ events, unmatched, onlyHereLabel }: {
  events: EvidenceEvent[];
  unmatched?: Set<string>;
  onlyHereLabel: string;
}) {
  const { t } = useI18n();
  const badgeLabel = (kind: EvidenceEvent['kind']) => (kind === 'analytics' ? t.evidences.badgeAnalytics
    : kind === 'endpoint' ? t.evidences.badgeEndpoint
      : kind === 'error' ? t.evidences.badgeError : t.evidences.badgeDeepLink);
  return (
    <div style={styles.timeline}>
      {events.map((event) => {
        const isUnmatched = unmatched?.has(event.id);
        const color = KIND_COLORS[event.kind] ?? '#8b949e';
        return (
          <div key={event.id} style={styles.eventRow}>
            <span style={styles.eventTime}>{formatRelativeTime(event.atMs)}</span>
            <span style={styles.railCell}>
              <span style={{ ...styles.eventDot, background: color, boxShadow: `0 0 0 4px ${color}33` }} />
            </span>
            <div style={{
              ...styles.eventBody,
              background: KIND_TINTS[event.kind] ?? 'rgba(139,148,158,0.10)',
              borderLeft: `3px solid ${color}`,
              ...(isUnmatched ? styles.eventUnmatched : {}),
            }}>
              <div style={styles.eventTitle}>
                <span style={{ ...styles.kindBadge, background: color }}>{badgeLabel(event.kind)}</span>
                {event.kind === 'endpoint' && event.method ? (
                  <>
                    <span style={{ ...styles.methodBadge, background: METHOD_COLORS[event.method.toUpperCase()] ?? '#8b949e' }}>
                      {event.method.toUpperCase()}
                    </span>
                    <span style={styles.eventPath}>{event.path ?? event.title}</span>
                    {event.status != null ? (
                      <span style={{ ...styles.eventStatus, color: statusColor(event.status) }}>→ {event.status}</span>
                    ) : null}
                  </>
                ) : (
                  <span>{event.title}</span>
                )}
                {event.source ? <span style={styles.eventSource}> {event.source}</span> : null}
                {isUnmatched ? <span style={styles.onlyHere}> {onlyHereLabel}</span> : null}
              </div>
              {event.subtitle ? <div style={styles.eventSubtitle}>{event.subtitle}</div> : null}
              {event.params && Object.keys(event.params).length > 0 ? (
                <div style={styles.params}>
                  {Object.entries(event.params).map(([key, value]) => (
                    <span key={key} style={styles.param}>
                      <span style={styles.paramKey}>{key}</span>
                      <span style={styles.paramValue}>{String(value)}</span>
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function EvidencePlayer({ record, unmatched, onlyHereLabel, syncRef, onTime }: {
  record: EvidenceRecord;
  unmatched?: Set<string>;
  onlyHereLabel: string;
  syncRef?: (el: HTMLVideoElement | null) => void;
  onTime?: (seconds: number) => void;
}) {
  return (
    <div style={styles.playerColumn}>
      <div style={styles.playerName}>{record.meta.name}</div>
      <video
        ref={syncRef}
        src={videoUrl(record.meta.id)}
        controls
        style={styles.video}
        onTimeUpdate={(e) => onTime?.(e.currentTarget.currentTime)}
      />
      <TimelineList events={record.events} unmatched={unmatched} onlyHereLabel={onlyHereLabel} />
    </div>
  );
}

export function EvidencesView() {
  const { t } = useI18n();
  const [metas, setMetas] = useState<EvidenceMeta[]>([]);
  const [selected, setSelected] = useState<EvidenceRecord | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareRecords, setCompareRecords] = useState<EvidenceRecord[] | null>(null);
  const videoRefs = useRef<(HTMLVideoElement | null)[]>([]);
  const syncingRef = useRef(false);

  const refresh = useCallback(async () => {
    try {
      setMetas(await window.mockforge.evidences.list());
    } catch {
      setMetas([]);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const interval = setInterval(() => void refresh(), 5000);
    // A .mockforge file opened via the OS lands in the library from the
    // main process; App shows the toast, here we just refresh the list.
    const unsubscribe = window.mockforge.evidences.onImported(() => void refresh());
    return () => {
      clearInterval(interval);
      unsubscribe();
    };
  }, [refresh]);

  const toggleCompare = (id: string) => {
    setCompareIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev.slice(-1), id]));
  };

  const openCompare = async () => {
    if (compareIds.length !== 2) return;
    try {
      const records = await Promise.all(compareIds.map((id) => window.mockforge.evidences.get(id)));
      if (records[0] && records[1]) {
        setCompareRecords(records as EvidenceRecord[]);
        setSelected(null);
      } else {
        showToast(t.evidences.notFound, 'error');
        void refresh();
      }
    } catch {
      showToast(t.evidences.notFound, 'error');
    }
  };

  const comparison = useMemo(() => (
    compareRecords ? compareEvidenceTimelines(compareRecords[0].events, compareRecords[1].events) : null
  ), [compareRecords]);

  const syncTime = (sourceIndex: number, seconds: number) => {
    if (syncingRef.current) return;
    const other = videoRefs.current[1 - sourceIndex];
    if (other && Math.abs(other.currentTime - seconds) > 0.35) {
      syncingRef.current = true;
      other.currentTime = seconds;
      setTimeout(() => { syncingRef.current = false; }, 100);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm(t.evidences.deleteConfirm)) return;
    try {
      const deleted = await window.mockforge.evidences.delete(id);
      if (!deleted) showToast(t.evidences.notFound, 'error');
    } catch {
      showToast(t.evidences.notFound, 'error');
    }
    if (selected?.meta.id === id) setSelected(null);
    setCompareRecords((prev) => (prev?.some((r) => r.meta.id === id) ? null : prev));
    setCompareIds((prev) => prev.filter((x) => x !== id));
    void refresh();
  };

  const handleExport = async (id: string, format: 'video' | 'mockforge') => {
    try {
      const result = await window.mockforge.evidences.export(id, format);
      if (result.success) showToast(t.mirror.recordingSaved, 'success');
      else if (!result.canceled && result.error) showToast(result.error, 'error');
    } catch (error) {
      showToast(error instanceof Error ? error.message : t.evidences.notFound, 'error');
    }
  };

  const handleImport = async () => {
    try {
      const result = await window.mockforge.evidences.import();
      if (result.canceled) return;
      if (result.success && result.record) {
        showToast(t.evidences.imported(result.record.meta.name), 'success');
        // Multi-import: some files may have failed while others landed.
        if (result.error) showToast(`${t.evidences.importFailed}: ${result.error}`, 'error');
        setCompareRecords(null);
        setSelected(result.record);
        void refresh();
      } else {
        showToast(result.error ? `${t.evidences.importFailed}: ${result.error}` : t.evidences.importFailed, 'error');
      }
    } catch (error) {
      showToast(
        error instanceof Error ? `${t.evidences.importFailed}: ${error.message}` : t.evidences.importFailed,
        'error',
      );
    }
  };

  const openSelected = async (id: string) => {
    try {
      const record = await window.mockforge.evidences.get(id);
      if (record) setSelected(record);
      else {
        showToast(t.evidences.notFound, 'error');
        void refresh();
      }
    } catch {
      showToast(t.evidences.notFound, 'error');
    }
  };

  if (compareRecords && comparison) {
    return (
      <div style={styles.wrap}>
        <div style={styles.headerRow}>
          <button type="button" style={styles.secondaryBtn} onClick={() => setCompareRecords(null)}>
            ← {t.evidences.back}
          </button>
          <h2 style={styles.title}>{t.evidences.compare}</h2>
        </div>
        <div style={styles.compareGrid}>
          <EvidencePlayer
            record={compareRecords[0]}
            unmatched={comparison.unmatchedA}
            onlyHereLabel={t.evidences.onlyHere}
            syncRef={(el) => { videoRefs.current[0] = el; }}
            onTime={(s) => syncTime(0, s)}
          />
          <EvidencePlayer
            record={compareRecords[1]}
            unmatched={comparison.unmatchedB}
            onlyHereLabel={t.evidences.onlyHere}
            syncRef={(el) => { videoRefs.current[1] = el; }}
            onTime={(s) => syncTime(1, s)}
          />
        </div>
      </div>
    );
  }

  if (selected) {
    return (
      <div style={styles.wrap}>
        <div style={styles.headerRow}>
          <button type="button" style={styles.secondaryBtn} onClick={() => setSelected(null)}>
            ← {t.evidences.back}
          </button>
          <h2 style={styles.title}>{selected.meta.name}</h2>
          <button type="button" style={styles.secondaryBtn} onClick={() => void handleExport(selected.meta.id, 'video')}>
            {t.evidences.exportVideo}
          </button>
          <button type="button" style={styles.secondaryBtn} onClick={() => void handleExport(selected.meta.id, 'mockforge')}>
            {t.evidences.exportMockforge}
          </button>
        </div>
        <EvidencePlayer record={selected} onlyHereLabel={t.evidences.onlyHere} />
      </div>
    );
  }

  return (
    <div style={styles.wrap}>
      <div style={styles.headerRow}>
        <h2 style={styles.title}>{t.evidences.title}</h2>
        <button type="button" style={styles.secondaryBtn} onClick={() => void handleImport()}>
          {t.evidences.import}
        </button>
      </div>
      <p style={styles.body}>{t.evidences.body}</p>
      {metas.length === 0 ? (
        <p style={styles.empty}>{t.evidences.empty}</p>
      ) : (
        <>
          <div style={styles.headerRow}>
            <span style={styles.hint}>{t.evidences.compareHint}</span>
            <button
              type="button"
              style={{ ...styles.primaryBtn, ...(compareIds.length === 2 ? {} : styles.disabledBtn) }}
              disabled={compareIds.length !== 2}
              onClick={() => void openCompare()}
            >
              {t.evidences.compare} ({compareIds.length}/2)
            </button>
          </div>
          <div style={styles.grid}>
            {metas.map((meta) => (
              <div key={meta.id} style={styles.card}>
                <video src={`${videoUrl(meta.id)}#t=0.5`} style={styles.cardVideo} preload="metadata" muted />
                <div style={styles.cardName}>{meta.name}</div>
                <div style={styles.cardMeta}>
                  {new Date(meta.createdAt).toLocaleString()} · {formatRelativeTime(meta.durationMs)}
                  {' · '}{meta.eventCount} {t.evidences.events}
                  {meta.deviceId ? ` · ${meta.deviceId}` : ''}
                </div>
                <div style={styles.cardActions}>
                  <button
                    type="button"
                    style={styles.secondaryBtn}
                    onClick={() => void openSelected(meta.id)}
                  >
                    ▶
                  </button>
                  <label style={styles.compareCheck}>
                    <input type="checkbox" checked={compareIds.includes(meta.id)} onChange={() => toggleCompare(meta.id)} />
                    {t.evidences.compare}
                  </label>
                  <button type="button" style={styles.secondaryBtn} onClick={() => void handleExport(meta.id, 'video')}>
                    {t.evidences.exportVideo}
                  </button>
                  <button type="button" style={styles.secondaryBtn} onClick={() => void handleExport(meta.id, 'mockforge')}>
                    {t.evidences.exportMockforge}
                  </button>
                  <button type="button" style={styles.dangerBtn} onClick={() => void handleDelete(meta.id)}>
                    {t.evidences.delete}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrap: { flex: 1, overflowY: 'auto', padding: 24, display: 'flex', flexDirection: 'column', gap: 14 },
  title: { margin: 0, fontSize: 22, fontWeight: 700 },
  body: { margin: 0, lineHeight: 1.6, opacity: 0.75, maxWidth: 720 },
  empty: { opacity: 0.6, marginTop: 24 },
  hint: { opacity: 0.7, fontSize: 13 },
  headerRow: { display: 'flex', alignItems: 'center', gap: 12 },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 16 },
  card: { border: '1px solid var(--border, #30363d)', borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 },
  cardVideo: { width: '100%', aspectRatio: '16/9', background: '#000', borderRadius: 8 },
  cardName: { fontWeight: 700, fontSize: 14, wordBreak: 'break-all' },
  cardMeta: { fontSize: 12, opacity: 0.7 },
  cardActions: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  compareCheck: { display: 'flex', alignItems: 'center', gap: 5, fontSize: 13, cursor: 'pointer' },
  primaryBtn: { padding: '7px 14px', borderRadius: 7, border: 'none', background: '#a371f7', color: '#fff', fontWeight: 700, cursor: 'pointer' },
  disabledBtn: { opacity: 0.45, cursor: 'not-allowed' },
  secondaryBtn: { padding: '6px 12px', borderRadius: 7, border: '1px solid var(--border, #30363d)', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 13 },
  dangerBtn: { padding: '6px 12px', borderRadius: 7, border: '1px solid rgba(248,81,73,0.5)', background: 'transparent', color: '#f85149', cursor: 'pointer', fontSize: 13 },
  compareGrid: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, alignItems: 'start' },
  playerColumn: { display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 },
  playerName: { fontWeight: 700, wordBreak: 'break-all' },
  video: { width: '100%', aspectRatio: '16/9', background: '#000', borderRadius: 10 },
  timeline: { display: 'flex', flexDirection: 'column', gap: 14, position: 'relative' },
  eventRow: { display: 'flex', gap: 10, alignItems: 'stretch' },
  railCell: { position: 'relative', width: 18, flexShrink: 0, display: 'flex', justifyContent: 'center', background: 'linear-gradient(rgba(139,148,158,0.35), rgba(192,132,252,0.7)) center / 3px 100% no-repeat' },
  eventUnmatched: { background: 'rgba(255,166,87,0.12)', outline: '1px solid rgba(255,166,87,0.45)' },
  eventTime: { fontVariantNumeric: 'tabular-nums', opacity: 0.65, fontSize: 13, paddingTop: 2 },
  eventDot: { width: 12, height: 12, borderRadius: '50%', marginTop: 14, flexShrink: 0, zIndex: 1 },
  eventBody: { minWidth: 0, flex: 1, padding: '12px 16px', borderRadius: 10 },
  kindBadge: { color: '#0d1117', fontSize: 12, fontWeight: 800, letterSpacing: 0.8, borderRadius: 999, padding: '3px 11px', marginRight: 10, verticalAlign: 2 },
  methodBadge: { color: '#0d1117', fontSize: 10.5, fontWeight: 800, borderRadius: 999, padding: '2px 8px', marginRight: 8, verticalAlign: 2 },
  eventPath: { fontFamily: 'monospace', fontSize: 14 },
  eventStatus: { fontFamily: 'monospace', fontWeight: 800, marginLeft: 8 },
  eventTitle: { fontWeight: 600, fontSize: 14, wordBreak: 'break-word' },
  eventSource: { opacity: 0.55, fontWeight: 400, fontSize: 11.5 },
  onlyHere: { color: '#ffa657', fontSize: 12, fontWeight: 700 },
  eventSubtitle: { fontSize: 13, opacity: 0.65, marginTop: 5 },
  // Borderless two-column key/value params, matching the video composer:
  // muted key left, bright bold mono value right, wide column gutter.
  params: { display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: 44, rowGap: 7, marginTop: 10 },
  param: { display: 'flex', justifyContent: 'space-between', gap: 16, alignItems: 'baseline', fontFamily: 'monospace', fontSize: 12.5, minWidth: 0 },
  paramKey: { opacity: 0.6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  paramValue: { fontWeight: 700, textAlign: 'right', wordBreak: 'break-word' },
};
