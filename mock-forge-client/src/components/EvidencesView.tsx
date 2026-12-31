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
  analytics: '#a371f7',
  endpoint: '#58a6ff',
  error: '#f85149',
  deeplink: '#ffa657',
};

function videoUrl(id: string): string {
  return `mockforge-evidence://${id}/video`;
}

function TimelineList({ events, unmatched, onlyHereLabel }: {
  events: EvidenceEvent[];
  unmatched?: Set<string>;
  onlyHereLabel: string;
}) {
  return (
    <div style={styles.timeline}>
      {events.map((event) => {
        const isUnmatched = unmatched?.has(event.id);
        return (
          <div key={event.id} style={{ ...styles.eventRow, ...(isUnmatched ? styles.eventUnmatched : {}) }}>
            <span style={styles.eventTime}>{formatRelativeTime(event.atMs)}</span>
            <span style={{ ...styles.eventDot, background: KIND_COLORS[event.kind] }} />
            <div style={styles.eventBody}>
              <div style={styles.eventTitle}>
                {event.title}
                {event.source ? <span style={styles.eventSource}> {event.source}</span> : null}
                {isUnmatched ? <span style={styles.onlyHere}> {onlyHereLabel}</span> : null}
              </div>
              {event.subtitle ? <div style={styles.eventSubtitle}>{event.subtitle}</div> : null}
              {event.params && Object.keys(event.params).length > 0 ? (
                <div style={styles.chips}>
                  {Object.entries(event.params).map(([key, value]) => (
                    <span key={key} style={styles.chip}>
                      <span style={styles.chipKey}>{key}</span>
                      <span style={styles.chipValue}>{value}</span>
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
    return () => clearInterval(interval);
  }, [refresh]);

  const toggleCompare = (id: string) => {
    setCompareIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev.slice(-1), id]));
  };

  const openCompare = async () => {
    if (compareIds.length !== 2) return;
    const records = await Promise.all(compareIds.map((id) => window.mockforge.evidences.get(id)));
    if (records[0] && records[1]) {
      setCompareRecords(records as EvidenceRecord[]);
      setSelected(null);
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
    await window.mockforge.evidences.delete(id);
    if (selected?.meta.id === id) setSelected(null);
    setCompareIds((prev) => prev.filter((x) => x !== id));
    void refresh();
  };

  const handleExport = async (id: string) => {
    const result = await window.mockforge.evidences.export(id);
    if (!result.success && !result.canceled && result.error) showToast(result.error, 'error');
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
          <button type="button" style={styles.secondaryBtn} onClick={() => void handleExport(selected.meta.id)}>
            {t.evidences.export}
          </button>
        </div>
        <EvidencePlayer record={selected} onlyHereLabel={t.evidences.onlyHere} />
      </div>
    );
  }

  return (
    <div style={styles.wrap}>
      <h2 style={styles.title}>{t.evidences.title}</h2>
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
                    onClick={() => void window.mockforge.evidences.get(meta.id).then(setSelected)}
                  >
                    ▶
                  </button>
                  <label style={styles.compareCheck}>
                    <input type="checkbox" checked={compareIds.includes(meta.id)} onChange={() => toggleCompare(meta.id)} />
                    {t.evidences.compare}
                  </label>
                  <button type="button" style={styles.secondaryBtn} onClick={() => void handleExport(meta.id)}>
                    {t.evidences.export}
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
  timeline: { display: 'flex', flexDirection: 'column', gap: 4 },
  eventRow: { display: 'flex', gap: 10, alignItems: 'flex-start', padding: '8px 10px', borderRadius: 8 },
  eventUnmatched: { background: 'rgba(255,166,87,0.12)', outline: '1px solid rgba(255,166,87,0.45)' },
  eventTime: { fontVariantNumeric: 'tabular-nums', opacity: 0.65, fontSize: 13, paddingTop: 2 },
  eventDot: { width: 10, height: 10, borderRadius: '50%', marginTop: 5, flexShrink: 0 },
  eventBody: { minWidth: 0 },
  eventTitle: { fontWeight: 600, fontSize: 14, wordBreak: 'break-word' },
  eventSource: { color: '#a371f7', fontWeight: 500, fontSize: 12 },
  onlyHere: { color: '#ffa657', fontSize: 12, fontWeight: 700 },
  eventSubtitle: { fontSize: 13, opacity: 0.75 },
  chips: { display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  chip: { display: 'inline-flex', gap: 8, alignItems: 'baseline', border: '1px solid #46505a', borderRadius: 999, padding: '2px 10px', fontFamily: 'monospace', fontSize: 12.5 },
  chipKey: { opacity: 0.65 },
  chipValue: { fontWeight: 700 },
};
