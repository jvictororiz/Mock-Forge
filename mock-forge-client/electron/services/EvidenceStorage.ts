import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { homedir } from 'os';
import { basename, join } from 'path';
import { randomUUID } from 'crypto';
import type { EvidenceEvent, EvidenceMeta, EvidenceRecord } from '../../shared/evidence';

const DEFAULT_EVIDENCES_DIR = join(homedir(), '.mockforge', 'evidences');

function isSafeId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9-]+$/.test(id);
}

/** Names come from the renderer and end up in export file paths. */
export function sanitizeEvidenceName(name: unknown, fallback: string): string {
  const cleaned = typeof name === 'string'
    ? name.replace(/[/\\:*?"<>|]/g, '-').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 120)
    : '';
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : fallback;
}

const KINDS = new Set(['analytics', 'endpoint', 'error', 'deeplink']);

function sanitizeParams(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const params: Record<string, string> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      params[key] = String(v);
    }
  }
  return Object.keys(params).length > 0 ? params : undefined;
}

function sanitizeEvents(value: unknown[]): EvidenceEvent[] {
  const events: EvidenceEvent[] = [];
  const usedIds = new Set<string>();
  value.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return;
    const e = raw as Record<string, unknown>;
    if (typeof e.kind !== 'string' || !KINDS.has(e.kind)) return;
    if (typeof e.title !== 'string') return;
    const atMs = typeof e.atMs === 'number' && Number.isFinite(e.atMs) ? Math.max(0, e.atMs) : 0;
    let id = typeof e.id === 'string' && e.id ? e.id : `ev-${index + 1}`;
    if (usedIds.has(id)) id = `${id}-${index + 1}`;
    usedIds.add(id);
    const event: EvidenceEvent = {
      id,
      kind: e.kind as EvidenceEvent['kind'],
      atMs,
      title: e.title,
    };
    if (typeof e.subtitle === 'string') event.subtitle = e.subtitle;
    if (typeof e.source === 'string') event.source = e.source;
    if (typeof e.method === 'string') event.method = e.method;
    if (typeof e.path === 'string') event.path = e.path;
    if (typeof e.status === 'number' && Number.isFinite(e.status)) event.status = e.status;
    if (typeof e.durationMs === 'number' && Number.isFinite(e.durationMs)) event.durationMs = e.durationMs;
    if (e.mocked === 'request' || e.mocked === 'response' || e.mocked === 'both' || e.mocked === null) {
      event.mocked = e.mocked;
    }
    const params = sanitizeParams(e.params);
    if (params) event.params = params;
    events.push(event);
  });
  return events;
}

/**
 * Advanced evidence library: one folder per evidence under
 * ~/.mockforge/evidences/<id>/ with video.webm and evidence.json
 * (meta + structured timeline sidecar).
 *
 * Everything read back from disk is validated/sanitized: one corrupted
 * or hand-edited evidence.json must not break the whole library list
 * or crash the renderer.
 */
export class EvidenceStorage {
  constructor(private readonly baseDir: string = DEFAULT_EVIDENCES_DIR) {}

  private dirFor(id: string): string | null {
    if (!isSafeId(id)) return null;
    return join(this.baseDir, id);
  }

  list(): EvidenceMeta[] {
    let entries;
    try {
      if (!existsSync(this.baseDir)) return [];
      entries = readdirSync(this.baseDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const metas: EvidenceMeta[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const record = this.get(entry.name);
      if (record) metas.push(record.meta);
    }
    return metas.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(id: string): EvidenceRecord | null {
    const dir = this.dirFor(id);
    if (!dir) return null;
    try {
      const parsed = JSON.parse(readFileSync(join(dir, 'evidence.json'), 'utf8')) as EvidenceRecord;
      const meta = parsed?.meta;
      // The folder name is the identity used by delete/export/protocol;
      // a meta claiming a different id would point those at another folder.
      if (!meta || meta.id !== id || !Array.isArray(parsed.events)) return null;
      const events = sanitizeEvents(parsed.events);
      const createdAt = typeof meta.createdAt === 'string' && !Number.isNaN(Date.parse(meta.createdAt))
        ? meta.createdAt
        : new Date(0).toISOString();
      return {
        meta: {
          id,
          name: sanitizeEvidenceName(meta.name, id),
          createdAt,
          durationMs: typeof meta.durationMs === 'number' && Number.isFinite(meta.durationMs)
            ? Math.max(0, meta.durationMs)
            : 0,
          deviceId: typeof meta.deviceId === 'string' ? meta.deviceId : null,
          eventCount: events.length,
          mimeType: typeof meta.mimeType === 'string' && meta.mimeType ? meta.mimeType : 'video/webm',
          videoFile: typeof meta.videoFile === 'string' && meta.videoFile
            ? basename(meta.videoFile)
            : 'video.webm',
        },
        events,
      };
    } catch {
      return null;
    }
  }

  save(input: {
    name: string;
    durationMs: number;
    deviceId: string | null;
    mimeType: string;
    events: EvidenceEvent[];
    video: Buffer;
  }): EvidenceRecord {
    return this.create(input);
  }

  /**
   * Import an evidence unpacked from a `.mockforge` file. The file comes
   * from someone else, so nothing in it is trusted: it lands under a
   * fresh id and goes through the same name/event sanitization as a
   * fresh recording. Only the original creation time is preserved.
   */
  importRecord(record: EvidenceRecord, video: Buffer): EvidenceRecord {
    const meta = record?.meta;
    return this.create({
      name: typeof meta?.name === 'string' ? meta.name : '',
      durationMs: typeof meta?.durationMs === 'number' ? meta.durationMs : 0,
      deviceId: typeof meta?.deviceId === 'string' ? meta.deviceId : null,
      mimeType: typeof meta?.mimeType === 'string' ? meta.mimeType : 'video/webm',
      events: Array.isArray(record?.events) ? record.events : [],
      video,
      createdAt: typeof meta?.createdAt === 'string' && !Number.isNaN(Date.parse(meta.createdAt))
        ? meta.createdAt
        : undefined,
    });
  }

  private create(input: {
    name: string;
    durationMs: number;
    deviceId: string | null;
    mimeType: string;
    events: EvidenceEvent[];
    video: Buffer;
    createdAt?: string;
  }): EvidenceRecord {
    if (!input || !Buffer.isBuffer(input.video) || input.video.length === 0) {
      throw new Error('Evidence video is empty');
    }
    if (!Array.isArray(input.events)) {
      throw new Error('Evidence events must be an array');
    }
    const id = randomUUID();
    const mimeType = typeof input.mimeType === 'string' && input.mimeType ? input.mimeType : 'video/webm';
    const extension = mimeType.includes('mp4') ? 'mp4' : 'webm';
    const videoFile = `video.${extension}`;
    const events = sanitizeEvents(input.events);
    const meta: EvidenceMeta = {
      id,
      name: sanitizeEvidenceName(input.name, `evidence-${id.slice(0, 8)}`),
      createdAt: input.createdAt ?? new Date().toISOString(),
      durationMs: Number.isFinite(input.durationMs) ? Math.max(0, input.durationMs) : 0,
      deviceId: typeof input.deviceId === 'string' ? input.deviceId : null,
      eventCount: events.length,
      mimeType,
      videoFile,
    };
    const dir = join(this.baseDir, id);
    const record: EvidenceRecord = { meta, events };
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, videoFile), input.video);
      // Write the sidecar last, atomically: a folder without evidence.json
      // is invisible to the library instead of half-broken.
      const tmp = join(dir, 'evidence.json.tmp');
      writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf8');
      renameSync(tmp, join(dir, 'evidence.json'));
    } catch (error) {
      // Do not leave an orphan folder behind on disk-full etc.
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
      throw error;
    }
    return record;
  }

  delete(id: string): boolean {
    const dir = this.dirFor(id);
    if (!dir) return false;
    try {
      const stat = lstatSync(dir);
      // A planted symlink must not turn delete into rm -rf of its target.
      if (stat.isSymbolicLink()) {
        unlinkSync(dir);
        return true;
      }
      if (!stat.isDirectory()) return false;
      rmSync(dir, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  }

  /** Absolute video path for the evidence protocol handler, or null. */
  videoPath(id: string): string | null {
    const dir = this.dirFor(id);
    if (!dir) return null;
    const record = this.get(id);
    if (!record) return null;
    const path = join(dir, basename(record.meta.videoFile));
    return existsSync(path) ? path : null;
  }

  /** Raw video bytes for `.mockforge` packing, or null. */
  readVideo(id: string): Buffer | null {
    const path = this.videoPath(id);
    if (!path) return null;
    try {
      const video = readFileSync(path);
      return video.length > 0 ? video : null;
    } catch {
      return null;
    }
  }
}

export const evidenceStorage = new EvidenceStorage();
