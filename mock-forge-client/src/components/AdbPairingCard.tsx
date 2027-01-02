import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { useI18n } from '../hooks/useI18n';
import type { AdbPairingStatus } from '../../shared/adbPairing';

export function AdbPairingCard({ onConnected }: { onConnected: () => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<AdbPairingStatus | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualHost, setManualHost] = useState('');
  const [manualCode, setManualCode] = useState('');
  const connectedRef = useRef(onConnected);
  connectedRef.current = onConnected;

  const start = useCallback(async () => {
    const next = await window.mockforge.adb.pairStart();
    setStatus(next);
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const off = window.mockforge.adb.onPairStatus((next) => {
      setStatus((prev) => ({ ...prev, ...next }));
      if (next.state === 'connected') connectedRef.current();
    });
    void start();
    return () => {
      off();
      void window.mockforge.adb.pairStop();
    };
  }, [open, start]);

  useEffect(() => {
    if (!status?.qrPayload) {
      setQrDataUrl(null);
      return;
    }
    let cancelled = false;
    void QRCode.toDataURL(status.qrPayload, { width: 440, margin: 2 }).then((url) => {
      if (!cancelled) setQrDataUrl(url);
    });
    return () => {
      cancelled = true;
    };
  }, [status?.qrPayload]);

  useEffect(() => {
    if (status?.state !== 'waiting' || !status.expiresAt) {
      setSecondsLeft(null);
      return undefined;
    }
    const update = () => setSecondsLeft(Math.max(0, Math.round((status.expiresAt! - Date.now()) / 1000)));
    update();
    const interval = setInterval(update, 500);
    return () => clearInterval(interval);
  }, [status?.state, status?.expiresAt]);

  if (!open) {
    return (
      <button type="button" style={styles.openButton} onClick={() => setOpen(true)}>
        ▦ {t.devices.pairQrButton}
      </button>
    );
  }

  const state = status?.state ?? 'waiting';
  const statusText =
    state === 'waiting'
      ? t.devices.pairWaiting
      : state === 'pairing'
        ? t.devices.pairPairing
        : state === 'connecting'
          ? t.devices.pairConnecting
          : state === 'connected'
            ? t.devices.pairConnected(status?.deviceId ?? '')
            : state === 'expired'
              ? t.devices.pairExpired
              : (status?.error ?? '');
  const busy = state === 'pairing' || state === 'connecting';

  return (
    <div style={styles.card}>
      <div style={styles.header}>
        <span style={styles.title}>{t.devices.pairQrTitle}</span>
        <button type="button" style={styles.closeButton} onClick={() => setOpen(false)} title={t.devices.pairClose}>
          ×
        </button>
      </div>
      <div style={styles.body}>
        <div style={styles.qrBox}>
          {state === 'connected' ? (
            <div style={styles.successMark}>✓</div>
          ) : qrDataUrl && state !== 'error' && state !== 'expired' ? (
            <img src={qrDataUrl} alt="QR code" style={{ ...styles.qrImage, ...(busy ? styles.qrDimmed : {}) }} />
          ) : (
            <div style={styles.qrPlaceholder}>{state === 'error' || state === 'expired' ? '✕' : '…'}</div>
          )}
          {state === 'waiting' && secondsLeft !== null ? (
            <div style={styles.expiry}>{t.devices.pairExpiresIn(secondsLeft)}</div>
          ) : null}
        </div>
        <div style={styles.side}>
          <ol style={styles.steps}>
            {t.devices.pairQrSteps.map((step, index) => (
              <li key={index} style={styles.step}>
                {step}
              </li>
            ))}
          </ol>
          <div style={{ ...styles.status, ...(state === 'error' ? styles.statusError : {}), ...(state === 'connected' ? styles.statusOk : {}) }}>
            {busy ? <span style={styles.spinner} /> : null}
            {statusText}
          </div>
          {state === 'expired' || state === 'error' ? (
            <button type="button" style={styles.primaryButton} onClick={() => void start()}>
              {t.devices.pairNewCode}
            </button>
          ) : null}
        </div>
      </div>
      <button type="button" style={styles.manualToggle} onClick={() => setManualOpen((v) => !v)}>
        {manualOpen ? '▾' : '▸'} {t.devices.pairManualToggle}
      </button>
      {manualOpen ? (
        <div style={styles.manualBox}>
          <p style={styles.manualHint}>{t.devices.pairManualHint}</p>
          <div style={styles.manualRow}>
            <input
              style={styles.manualInput}
              value={manualHost}
              onChange={(e) => setManualHost(e.target.value)}
              placeholder="192.168.1.10:37123"
              spellCheck={false}
            />
            <input
              style={{ ...styles.manualInput, maxWidth: '110px' }}
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="123456"
              inputMode="numeric"
            />
            <button
              type="button"
              style={styles.primaryButton}
              disabled={!manualHost.trim() || manualCode.length !== 6 || busy}
              onClick={() => void window.mockforge.adb.pairManual(manualHost, manualCode)}
            >
              {t.devices.pairManualButton}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  openButton: {
    padding: '8px 14px',
    fontSize: '12px',
    fontWeight: 600,
    color: '#0d1117',
    background: 'var(--accent, #3fb68b)',
    border: 'none',
    borderRadius: '8px',
    cursor: 'pointer',
    marginBottom: '12px',
  },
  card: {
    border: '1px solid var(--border)',
    borderRadius: '12px',
    padding: '14px',
    marginBottom: '12px',
    background: 'var(--bg-secondary)',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: '12px',
  },
  title: {
    fontSize: '13px',
    fontWeight: 600,
    color: 'var(--text-primary)',
  },
  closeButton: {
    padding: '2px 8px',
    fontSize: '16px',
    color: 'var(--text-muted)',
    background: 'transparent',
    border: 'none',
    cursor: 'pointer',
  },
  body: {
    display: 'flex',
    gap: '16px',
    flexWrap: 'wrap',
  },
  qrBox: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '6px',
  },
  qrImage: {
    width: '220px',
    height: '220px',
    borderRadius: '12px',
    background: '#fff',
    padding: '8px',
    boxSizing: 'border-box',
  },
  qrDimmed: {
    opacity: 0.35,
  },
  qrPlaceholder: {
    width: '220px',
    height: '220px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    color: 'var(--text-muted)',
    background: 'var(--bg-primary)',
    borderRadius: '12px',
  },
  successMark: {
    width: '220px',
    height: '220px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: '84px',
    color: 'var(--accent, #3fb68b)',
    background: 'var(--bg-primary)',
    borderRadius: '12px',
  },
  expiry: {
    fontSize: '11px',
    color: 'var(--text-muted)',
    fontFamily: 'var(--font-mono)',
  },
  side: {
    flex: 1,
    minWidth: '220px',
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  },
  steps: {
    margin: 0,
    paddingLeft: '18px',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  step: {
    fontSize: '12px',
    lineHeight: 1.5,
    color: 'var(--text-secondary)',
  },
  status: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    fontSize: '12px',
    fontWeight: 600,
    color: 'var(--text-primary)',
  },
  statusError: {
    color: '#f85149',
    fontWeight: 400,
  },
  statusOk: {
    color: 'var(--accent, #3fb68b)',
  },
  spinner: {
    width: '14px',
    height: '14px',
    flexShrink: 0,
    border: '2px solid var(--border)',
    borderTopColor: 'var(--accent, #3fb68b)',
    borderRadius: '50%',
    animation: 'mockforge-spin 0.8s linear infinite',
  },
  primaryButton: {
    alignSelf: 'flex-start',
    padding: '7px 14px',
    fontSize: '12px',
    fontWeight: 600,
    color: '#0d1117',
    background: 'var(--accent, #3fb68b)',
    border: 'none',
    borderRadius: '8px',
    cursor: 'pointer',
  },
  manualToggle: {
    marginTop: '12px',
    padding: 0,
    fontSize: '12px',
    color: 'var(--text-muted)',
    background: 'transparent',
    border: 'none',
    cursor: 'pointer',
  },
  manualBox: {
    marginTop: '8px',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  manualHint: {
    margin: 0,
    fontSize: '11px',
    lineHeight: 1.5,
    color: 'var(--text-muted)',
  },
  manualRow: {
    display: 'flex',
    gap: '8px',
    flexWrap: 'wrap',
  },
  manualInput: {
    flex: 1,
    minWidth: '140px',
    padding: '7px 10px',
    fontSize: '12px',
    fontFamily: 'var(--font-mono)',
    color: 'var(--text-primary)',
    background: 'var(--bg-primary)',
    border: '1px solid var(--border)',
    borderRadius: '8px',
    outline: 'none',
  },
};
