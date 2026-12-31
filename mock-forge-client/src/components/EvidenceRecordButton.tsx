import React, { useEffect, useRef, useState } from 'react';
import { useI18n } from '../hooks/useI18n';
import { showToast } from '../utils/notify';
import { MirrorCanvasRecorder } from '../utils/mirrorCapture';
import {
  DEFAULT_EVIDENCE_CONFIG,
  EVIDENCE_SIZES,
  type EvidenceSize,
  EvidencePacingQueue,
  eventEnabledByConfig,
  formatRelativeTime,
  type EvidenceConfig,
  type EvidenceEvent,
} from '../../shared/evidence';
import { extractAnalyticsEvent } from '../../shared/logcat';
import { drawEvidenceFrame } from '../utils/evidenceComposer';
import { onEvidenceDeepLink } from '../utils/evidenceBus';
import { EvidencePreviewDialog } from './EvidencePreviewDialog';
import type { EvidenceRecord } from '../../shared/evidence';
import { useAppStore } from '../stores/appStore';
import appIcon from '../assets/app-icon.png';

const CONFIG_KEY = 'mockforge.evidenceConfig';

function readConfig(): EvidenceConfig {
  try {
    const parsed = JSON.parse(localStorage.getItem(CONFIG_KEY) ?? 'null') as Partial<EvidenceConfig> | null;
    if (parsed && typeof parsed === 'object') {
      // Validate field types: a corrupted/hand-edited config (e.g. filter
      // as a number) must not crash event filtering mid-recording.
      return {
        size: parsed.size === '1080p' ? '1080p' : '720p',
        analytics: parsed.analytics !== false,
        endpoints: parsed.endpoints !== false,
        errors: parsed.errors !== false,
        deeplinks: parsed.deeplinks !== false,
        filter: typeof parsed.filter === 'string' ? parsed.filter : '',
      };
    }
  } catch {
    // fall through to defaults
  }
  return DEFAULT_EVIDENCE_CONFIG;
}

interface Props {
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  deviceId?: string | null;
  enabled: boolean;
}

/**
 * Advanced evidence: records a composed 1920x1080 video (device + live
 * timeline) and saves it with its structured timeline to the Evidences tab.
 */
export function EvidenceRecordButton({ canvasRef, deviceId, enabled }: Props) {
  const { t, locale } = useI18n();
  const [configOpen, setConfigOpen] = useState(false);
  const [popoverPos, setPopoverPos] = useState({ top: 90, left: 90 });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [config, setConfig] = useState<EvidenceConfig>(readConfig);
  const [recording, setRecording] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [eventCount, setEventCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [previewRecord, setPreviewRecord] = useState<EvidenceRecord | null>(null);

  const recorderRef = useRef<MirrorCanvasRecorder | null>(null);
  const eventsRef = useRef<EvidenceEvent[]>([]);
  const startedAtRef = useRef(0);
  const phaseRef = useRef<'idle' | 'recording' | 'stopping'>('idle');
  const mountedRef = useRef(true);
  // Per-recording teardown pieces, filled by startRecording.
  const sessionRef = useRef<{
    unsubscribeAll: () => void;
    flushQueueToVideo: () => void;
    stopLogcatOnce: () => void;
    setAccepting: (accepting: boolean) => void;
    logcatDeviceId: string | null;
  } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // Switching tabs unmounts the mirror panel (unmountOnHide). Salvage
      // an in-progress recording instead of silently discarding it; a stop
      // already in flight is left to finish on its own.
      if (phaseRef.current === 'recording') {
        void finalizeRecordingRef.current?.();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateConfig = (next: EvidenceConfig) => {
    setConfig(next);
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(next));
    } catch {
      // persistence is best-effort
    }
  };

  const startRecording = async () => {
    if (phaseRef.current !== 'idle') return;
    const deviceCanvas = canvasRef.current;
    if (!deviceCanvas || deviceCanvas.width <= 0) {
      showToast(t.mirror.captureUnavailable, 'error');
      return;
    }
    if (!MirrorCanvasRecorder.isSupported()) {
      showToast(t.mirror.recordingUnsupported, 'error');
      return;
    }
    phaseRef.current = 'recording';
    setConfigOpen(false);

    const size = EVIDENCE_SIZES[config.size] ?? EVIDENCE_SIZES['720p'];
    const composed = document.createElement('canvas');
    composed.width = size.width;
    composed.height = size.height;
    const ctx = composed.getContext('2d');
    if (!ctx) { phaseRef.current = 'idle'; return; }

    const logo = new Image();
    logo.src = appIcon;

    const queue = new EvidencePacingQueue();
    const visible: EvidenceEvent[] = [];
    eventsRef.current = [];
    startedAtRef.current = performance.now();
    const now = () => performance.now() - startedAtRef.current;
    let seq = 0;
    let accepting = true;
    const pushEvent = (event: Omit<EvidenceEvent, 'id' | 'atMs'>) => {
      if (!accepting) return;
      const full: EvidenceEvent = { ...event, id: `ev-${seq += 1}`, atMs: Math.round(now()) };
      if (!eventEnabledByConfig(full, config)) return;
      eventsRef.current.push(full);
      queue.push(full);
      setEventCount(eventsRef.current.length);
    };

    // Endpoints: diff captured traffic by id.
    const seenTraffic = new Set(useAppStore.getState().traffic.map((r) => r.id));
    const unsubscribeTraffic = useAppStore.subscribe((state, prevState) => {
      if (state.traffic === prevState.traffic) return;
      for (const record of state.traffic) {
        if (seenTraffic.has(record.id) || record.pending) continue;
        seenTraffic.add(record.id);
        if (record.recordType === 'instability') continue;
        const mocked = record.mockedRequest && record.mockedResponse ? 'both'
          : record.mockedRequest ? 'request'
            : record.mockedResponse ? 'response' : null;
        const failed = !!record.connectionFailed && record.responseStatus == null;
        pushEvent({
          kind: 'endpoint',
          title: `${record.method} ${record.path}${record.responseStatus ? ` → ${record.responseStatus}` : ''}`,
          subtitle: [
            failed ? 'connection failed'
              : mocked === 'both' ? 'mock request + response'
                : mocked === 'request' ? 'mock request'
                  : mocked === 'response' ? 'mock response' : 'forward',
            record.durationMs != null ? `${record.durationMs}ms` : null,
          ].filter(Boolean).join(' · '),
          method: record.method,
          path: record.path,
          status: record.responseStatus ?? (failed ? 0 : undefined),
          durationMs: record.durationMs,
          mocked,
        });
      }
    });

    // Analytics + logcat errors.
    const unsubscribeLogcat = window.mockforge.logcat.onEntries((batch) => {
      for (const entry of batch) {
        const analytics = extractAnalyticsEvent(entry);
        if (analytics) {
          pushEvent({
            kind: 'analytics',
            title: analytics.name,
            source: analytics.source,
            params: analytics.params,
          });
        } else if (entry.level === 'E' || entry.level === 'F') {
          pushEvent({
            kind: 'error',
            title: entry.tag,
            subtitle: entry.message,
          });
        }
      }
    });
    if (deviceId) void window.mockforge.logcat.start(deviceId);

    const unsubscribeDeepLink = onEvidenceDeepLink((uri) => {
      pushEvent({ kind: 'deeplink', title: uri, subtitle: 'deep link' });
    });

    let raf = 0;
    let lastElapsedShown = -1;
    const draw = () => {
      const elapsed = now();
      visible.push(...queue.drain(elapsed));
      drawEvidenceFrame(ctx, deviceCanvas, logo, {
        elapsedMs: elapsed,
        visibleEvents: visible,
        waitingCount: queue.waiting,
        locale,
      });
      // Re-rendering the button at 60fps is wasteful; 10fps is plenty.
      if (elapsed - lastElapsedShown >= 100) {
        lastElapsedShown = elapsed;
        if (mountedRef.current) setElapsedMs(elapsed);
      }
      raf = requestAnimationFrame(draw);
    };
    draw();

    const recorder = new MirrorCanvasRecorder();
    recorderRef.current = recorder;
    let logcatStopped = false;
    const stopLogcatOnce = () => {
      if (logcatStopped) return;
      logcatStopped = true;
      // Balance the logcat.start above: without this the refcount leaked
      // one consumer per recording and the adb logcat process ran forever.
      if (deviceId) void window.mockforge.logcat.stop();
    };
    const teardown = () => {
      cancelAnimationFrame(raf);
      unsubscribeTraffic();
      unsubscribeLogcat();
      unsubscribeDeepLink();
      stopLogcatOnce();
    };
    try {
      recorder.start(composed, size.bitrate);
    } catch {
      teardown();
      phaseRef.current = 'idle';
      showToast(t.mirror.recordingUnsupported, 'error');
      return;
    }

    sessionRef.current = {
      unsubscribeAll: teardown,
      flushQueueToVideo: () => { visible.push(...queue.drainAll()); },
      stopLogcatOnce,
      setAccepting: (value: boolean) => { accepting = value; },
      logcatDeviceId: deviceId ?? null,
    };
    setEventCount(0);
    setElapsedMs(0);
    setRecording(true);
    // Keep the Traffic pane mounted across tab switches while recording;
    // otherwise unmountOnHide salvages a truncated evidence.
    useAppStore.getState().setEvidenceRecording(true);
  };

  const finalizeRecording = async () => {
    const recorder = recorderRef.current;
    if (!recorder || phaseRef.current !== 'recording') return;
    phaseRef.current = 'stopping';
    if (mountedRef.current) setBusy(true);
    const session = sessionRef.current;
    try {
      // Give the logcat service a beat to flush its last partial batch
      // while we are still subscribed, then stop accepting new events.
      if (session?.logcatDeviceId) {
        session.stopLogcatOnce();
        await new Promise((resolve) => setTimeout(resolve, 180));
      }
      session?.setAccepting(false);
      // Show the paced tail in the video instead of ending with events
      // that exist only in the JSON sidecar: flush the queue and keep
      // recording a short tail so the final frame is captured.
      session?.flushQueueToVideo();
      await new Promise((resolve) => setTimeout(resolve, 700));
      const durationMs = Math.round(performance.now() - startedAtRef.current);
      const { blob, mimeType } = await recorder.stop();
      session?.unsubscribeAll();
      sessionRef.current = null;
      const stamp = new Date().toISOString().slice(0, 23).replace(/[:T.]/g, '-');
      const record = await window.mockforge.evidences.save({
        name: `evidence-${stamp}`,
        durationMs,
        deviceId: deviceId ?? null,
        mimeType,
        events: eventsRef.current,
        video: await blob.arrayBuffer(),
      });
      // Saved to the library first; the preview dialog then offers
      // copy / save video / save .mockforge / keep / discard. On the
      // unmount-salvage path there is no UI left to show it in, so the
      // evidence simply stays in the library as before.
      if (mountedRef.current) {
        setPreviewRecord(record);
      } else {
        showToast(t.evidences.saved, 'success');
      }
    } catch {
      session?.unsubscribeAll();
      sessionRef.current = null;
      recorder.dispose();
      showToast(t.mirror.captureFailed, 'error');
    } finally {
      phaseRef.current = 'idle';
      recorderRef.current = null;
      useAppStore.getState().setEvidenceRecording(false);
      if (mountedRef.current) {
        setBusy(false);
        setRecording(false);
      }
    }
  };
  const finalizeRecordingRef = useRef(finalizeRecording);
  finalizeRecordingRef.current = finalizeRecording;

  const stopRecording = finalizeRecording;

  if (recording) {
    return (
      <button
        type="button"
        style={styles.recordingButton}
        onClick={() => void stopRecording()}
        disabled={busy}
        title={t.evidences.stopRecording}
      >
        <span style={styles.recDot} aria-hidden />
        {formatRelativeTime(elapsedMs)} · {eventCount}
      </button>
    );
  }

  return (
    <span style={styles.wrap}>
      <button
        type="button"
        style={{ ...styles.actionButton, ...(enabled ? {} : styles.disabled) }}
        ref={buttonRef}
        onClick={() => {
          const rect = buttonRef.current?.getBoundingClientRect();
          if (rect) {
            setPopoverPos({
              top: rect.bottom + 6,
              left: Math.max(8, Math.min(rect.right - 240, window.innerWidth - 252)),
            });
          }
          setConfigOpen((open) => !open);
        }}
        disabled={!enabled || busy}
        title={t.evidences.recordAdvanced}
        aria-label={t.evidences.recordAdvanced}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <rect x="2" y="5" width="13" height="14" rx="2" />
          <path d="M15 10l7-3v10l-7-3" />
          <path d="M5 9h7M5 13h5" />
        </svg>
      </button>
      {configOpen ? (
        <div style={{ ...styles.popover, top: popoverPos.top, left: popoverPos.left }}>
          <div style={styles.popoverTitle}>{t.evidences.recordAdvanced}</div>
          {([
            ['analytics', t.evidences.sourceAnalytics],
            ['endpoints', t.evidences.sourceEndpoints],
            ['errors', t.evidences.sourceErrors],
            ['deeplinks', t.evidences.sourceDeepLinks],
          ] as const).map(([key, label]) => (
            <label key={key} style={styles.checkRow}>
              <input
                type="checkbox"
                checked={config[key]}
                onChange={(e) => updateConfig({ ...config, [key]: e.target.checked })}
              />
              {label}
            </label>
          ))}
          <div style={styles.sizeRow}>
            {(['720p', '1080p'] as EvidenceSize[]).map((size) => (
              <button
                key={size}
                type="button"
                style={{ ...styles.sizeBtn, ...(config.size === size ? styles.sizeBtnActive : {}) }}
                onClick={() => updateConfig({ ...config, size })}
              >
                {size === '720p' ? '1280×720' : '1920×1080'}
              </button>
            ))}
          </div>
          <input
            type="text"
            value={config.filter}
            onChange={(e) => updateConfig({ ...config, filter: e.target.value })}
            placeholder={t.evidences.filterPlaceholder}
            style={styles.filterInput}
          />
          <button
            type="button"
            style={styles.startButton}
            disabled={busy}
            onClick={() => void startRecording()}
          >
            {t.evidences.startRecording}
          </button>
        </div>
      ) : null}
      <EvidencePreviewDialog record={previewRecord} onClose={() => setPreviewRecord(null)} />
    </span>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrap: { position: 'relative', display: 'inline-flex' },
  actionButton: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    border: '1px solid rgba(163, 113, 247, 0.55)',
    background: 'rgba(163, 113, 247, 0.14)',
    color: '#c4a6ff',
    width: '30px',
    height: '30px',
    borderRadius: '6px',
    cursor: 'pointer',
    padding: 0,
  },
  disabled: { opacity: 0.45, cursor: 'not-allowed' },
  recordingButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    border: '1px solid rgba(255, 107, 107, 0.65)',
    background: '#8b2f2f',
    color: '#fff',
    height: '30px',
    borderRadius: '6px',
    cursor: 'pointer',
    padding: '0 10px',
    fontSize: 12,
    fontVariantNumeric: 'tabular-nums',
  },
  recDot: {
    width: 8,
    height: 8,
    borderRadius: '50%',
    background: '#ff6b6b',
    display: 'inline-block',
  },
  popover: {
    position: 'fixed',
    zIndex: 1000,
    width: 240,
    padding: 14,
    borderRadius: 10,
    border: '1px solid var(--border, #30363d)',
    background: 'var(--surface, #161b22)',
    boxShadow: '0 16px 40px rgba(0,0,0,0.5)',
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  },
  popoverTitle: { fontWeight: 700, fontSize: 13, marginBottom: 2 },
  checkRow: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' },
  filterInput: {
    padding: '6px 8px',
    borderRadius: 6,
    border: '1px solid var(--border, #30363d)',
    background: 'transparent',
    color: 'inherit',
    fontSize: 13,
  },
  sizeRow: { display: 'flex', gap: 8 },
  sizeBtn: {
    flex: 1, padding: '6px 8px', borderRadius: 6, cursor: 'pointer',
    border: '1px solid var(--border, #30363d)', background: 'transparent',
    color: 'inherit', fontSize: 12.5,
  },
  sizeBtnActive: { borderColor: '#a371f7', background: 'rgba(163,113,247,0.16)', fontWeight: 700 },
  startButton: {
    marginTop: 4,
    padding: '8px 10px',
    borderRadius: 6,
    border: 'none',
    background: '#a371f7',
    color: '#fff',
    fontWeight: 700,
    cursor: 'pointer',
  },
};
