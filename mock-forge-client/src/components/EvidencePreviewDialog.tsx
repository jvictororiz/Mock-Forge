import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../hooks/useI18n';
import { showToast } from '../utils/notify';
import { formatRelativeTime, type EvidenceRecord } from '../../shared/evidence';

interface EvidencePreviewDialogProps {
  /** The just-recorded evidence, already saved to the library. */
  record: EvidenceRecord | null;
  onClose: () => void;
}

/**
 * Post-recording preview for advanced evidence, mirroring the normal
 * mirror recording dialog (MirrorCaptureDialog). The evidence is already
 * in the library (~/.mockforge/evidences); from here the user can copy
 * or save just the video to share anywhere, save a single .mockforge
 * file (video + timeline, only MockForge reads it), keep it in the
 * library, or discard the recording. Copy/save keep the dialog open so
 * several options can be used; Keep / × closes, Discard deletes.
 */
export function EvidencePreviewDialog({ record, onClose }: EvidencePreviewDialogProps) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [previewError, setPreviewError] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    setPreviewError(false);
    const video = videoRef.current;
    if (!video || !record) return;
    video.load();
    void video.play().catch(() => {
      // Autoplay may fail until user interacts; controls still work.
    });
  }, [record]);

  if (!record) {
    return null;
  }
  const { meta } = record;

  const handleCopy = async () => {
    setBusy(true);
    try {
      const result = await window.mockforge.evidences.copyVideo(meta.id);
      if (result.success) showToast(t.mirror.recordingCopied, 'success');
      else showToast(result.error ?? t.mirror.captureFailed, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async (format: 'video' | 'mockforge') => {
    setBusy(true);
    try {
      const result = await window.mockforge.evidences.export(meta.id, format);
      if (result.canceled) return;
      if (result.success) showToast(t.mirror.recordingSaved, 'success');
      else showToast(result.error ?? t.mirror.captureFailed, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDiscard = async () => {
    if (!confirm(t.evidences.discardConfirm)) return;
    setBusy(true);
    try {
      await window.mockforge.evidences.delete(meta.id);
      showToast(t.evidences.discarded, 'success');
      onClose();
    } catch {
      showToast(t.evidences.notFound, 'error');
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div style={styles.overlay} onMouseDown={onClose}>
      <div
        style={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t.evidences.previewTitle}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div style={styles.header}>
          <span style={styles.title}>{t.evidences.previewTitle}</span>
          <button
            type="button"
            style={styles.closeButton}
            onClick={onClose}
            aria-label={t.evidences.keepInLibrary}
          >
            ×
          </button>
        </div>

        <div style={styles.previewWrap}>
          {previewError ? (
            <div style={styles.previewError}>{t.mirror.capturePreviewFailed}</div>
          ) : (
            <video
              ref={videoRef}
              src={`mockforge-evidence://${meta.id}/video`}
              style={styles.videoPreview}
              controls
              playsInline
              preload="auto"
              muted
              loop
              onError={() => setPreviewError(true)}
            />
          )}
        </div>

        <div style={styles.meta}>
          <span style={styles.metaName}>{meta.name}</span>
          <span>
            {formatRelativeTime(meta.durationMs)} · {meta.eventCount} {t.evidences.events}
          </span>
        </div>
        <p style={styles.hint}>{t.evidences.previewHint}</p>

        <div style={styles.actions}>
          <button
            type="button"
            style={styles.dangerButton}
            onClick={() => void handleDiscard()}
            disabled={busy}
          >
            {t.evidences.discard}
          </button>
          <span style={styles.actionsSpacer} />
          <button
            type="button"
            style={styles.secondaryButton}
            onClick={() => void handleCopy()}
            disabled={busy}
          >
            {t.evidences.copyVideo}
          </button>
          <button
            type="button"
            style={styles.secondaryButton}
            onClick={() => void handleSave('video')}
            disabled={busy}
          >
            {t.evidences.saveVideoOnly}
          </button>
          <button
            type="button"
            style={styles.secondaryButton}
            onClick={() => void handleSave('mockforge')}
            disabled={busy}
          >
            {t.evidences.saveMockforge}
          </button>
          <button
            type="button"
            style={styles.primaryButton}
            onClick={onClose}
            disabled={busy}
          >
            {t.evidences.keepInLibrary}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

const styles: Record<string, React.CSSProperties> = {
  overlay: {
    position: 'fixed',
    inset: 0,
    background: 'rgba(0, 0, 0, 0.55)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '24px',
    zIndex: 2000,
  },
  dialog: {
    width: 'min(640px, 100%)',
    maxHeight: 'min(90vh, 860px)',
    display: 'flex',
    flexDirection: 'column',
    borderRadius: '10px',
    border: '1px solid var(--border)',
    background: 'var(--bg-primary)',
    boxShadow: '0 16px 48px rgba(0, 0, 0, 0.35)',
    overflow: 'hidden',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
    padding: '12px 14px',
    borderBottom: '1px solid var(--border)',
  },
  title: {
    fontSize: '13px',
    fontWeight: 600,
    color: 'var(--text-primary)',
  },
  closeButton: {
    border: '1px solid var(--border)',
    background: 'var(--bg-secondary)',
    color: 'var(--text-muted)',
    width: '24px',
    height: '24px',
    borderRadius: '4px',
    cursor: 'pointer',
    lineHeight: 1,
    fontSize: '16px',
    flexShrink: 0,
  },
  previewWrap: {
    padding: '12px',
    background: '#0d1117',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: '240px',
    maxHeight: '56vh',
    overflow: 'auto',
  },
  previewError: {
    padding: '16px',
    textAlign: 'center',
    color: 'var(--text-muted)',
    fontSize: '12px',
    lineHeight: 1.5,
  },
  videoPreview: {
    display: 'block',
    width: '100%',
    maxWidth: '100%',
    maxHeight: '54vh',
    borderRadius: '6px',
    background: '#000',
  },
  meta: {
    display: 'flex',
    justifyContent: 'space-between',
    gap: '12px',
    padding: '10px 14px 0',
    fontSize: '12px',
    color: 'var(--text-muted)',
    fontVariantNumeric: 'tabular-nums',
  },
  metaName: {
    fontWeight: 600,
    color: 'var(--text-primary)',
    wordBreak: 'break-all',
  },
  hint: {
    margin: 0,
    padding: '6px 14px 0',
    fontSize: '12px',
    lineHeight: 1.5,
    color: 'var(--text-muted)',
  },
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px',
    padding: '12px 14px',
    marginTop: '10px',
    borderTop: '1px solid var(--border)',
  },
  actionsSpacer: {
    flex: 1,
  },
  primaryButton: {
    padding: '6px 12px',
    fontSize: '12px',
    fontWeight: 600,
    color: '#fff',
    borderRadius: '6px',
    border: '1px solid #a371f7',
    background: '#a371f7',
    cursor: 'pointer',
  },
  secondaryButton: {
    padding: '6px 12px',
    fontSize: '12px',
    color: 'var(--text-secondary)',
    borderRadius: '6px',
    border: '1px solid var(--border)',
    background: 'var(--bg-secondary)',
    cursor: 'pointer',
  },
  dangerButton: {
    padding: '6px 12px',
    fontSize: '12px',
    color: '#f85149',
    borderRadius: '6px',
    border: '1px solid rgba(248, 81, 73, 0.5)',
    background: 'transparent',
    cursor: 'pointer',
  },
};
