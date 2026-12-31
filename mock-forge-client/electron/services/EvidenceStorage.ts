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
import { basename, join, resolve, sep } from 'path';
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

// Imported .mockforge files are untrusted: cap what a crafted timeline
// can make the library store and the renderer draw. Real recordings are
// orders of magnitude below every limit here.
const MAX_EVENTS = 50_000;
const MAX_PARAMS = 64;
const MAX_PARAM_KEY = 200;
const MAX_PARAM_VALUE = 2_000;
const MAX_TITLE = 500;
const MAX_SUBTITLE = 2_000;
const MAX_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

/** Only the two containers the recorder produces; anything else in a
 * hand-edited/imported meta (codecs params, text/html, ...) is dropped
 * so protocol/clipboard consumers always see a plain video MIME. */
export function canonicalEvidenceMime(mimeType: unknown): string {
  return typeof mimeType === 'string' && mimeType.includes('mp4') ? 'video/mp4' : 'video/webm';
}

function capped(value: unknown, max: number): string | undefined {
  return typeof value === 'string' ? value.slice(0, max) : undefined;
}

function cappedDuration(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(MAX_DURATION_MS, Math.max(0, value))
    : 0;
}

function sanitizeParams(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const params: Record<string, string> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (Object.keys(params).length >= MAX_PARAMS) break;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      params[key.slice(0, MAX_PARAM_KEY)] = String(v).slice(0, MAX_PARAM_VALUE);
    }
  }
  return Object.keys(params).length > 0 ? params : undefined;
}

const MAX_TIMELINE_BYTES = 32 * 1024 * 1024;

function sanitizeEvents(value: unknown[]): EvidenceEvent[] {
  const events: EvidenceEvent[] = [];
  const usedIds = new Set<string>();
  // Per-field caps alone do not bound the total: 50k events x 64 params
  // x 2k chars would make JSON.stringify throw / write a multi-GB
  // sidecar. Stop accepting events once the approximate serialized
  // size passes the same budget the .mockforge reader allows.
  let approxBytes = 0;
  value.slice(0, MAX_EVENTS).forEach((raw, index) => {
    if (approxBytes > MAX_TIMELINE_BYTES) return;
    if (!raw || typeof raw !== 'object') return;
    const e = raw as Record<string, unknown>;
    if (typeof e.kind !== 'string' || !KINDS.has(e.kind)) return;
    if (typeof e.title !== 'string') return;
    const atMs = cappedDuration(e.atMs);
    let id = typeof e.id === 'string' && e.id ? e.id : `ev-${index + 1}`;
    if (usedIds.has(id)) id = `${id}-${index + 1}`;
    usedIds.add(id);
    const event: EvidenceEvent = {
      id,
      kind: e.kind as EvidenceEvent['kind'],
      atMs,
      title: e.title.slice(0, MAX_TITLE),
    };
    const subtitle = capped(e.subtitle, MAX_SUBTITLE);
    if (subtitle !== undefined) event.subtitle = subtitle;
    const source = capped(e.source, MAX_TITLE);
    if (source !== undefined) event.source = source;
    const method = capped(e.method, 20);
    if (method !== undefined) event.method = method;
    const path = capped(e.path, MAX_SUBTITLE);
    if (path !== undefined) event.path = path;
    if (typeof e.status === 'number' && Number.isFinite(e.status)) {
      event.status = Math.min(999, Math.max(0, Math.round(e.status)));
    }
    if (typeof e.durationMs === 'number' && Number.isFinite(e.durationMs)) {
      event.durationMs = cappedDuration(e.durationMs);
    }
    if (e.mocked === 'request' || e.mocked === 'response' || e.mocked === 'both' || e.mocked === null) {
      event.mocked = e.mocked;
    }
    const params = sanitizeParams(e.params);
    if (params) event.params = params;
    approxBytes += JSON.stringify(event).length;
    if (approxBytes > MAX_TIMELINE_BYTES) return;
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
          durationMs: cappedDuration(meta.durationMs),
          deviceId: capped(meta.deviceId, MAX_TITLE) ?? null,
          eventCount: events.length,
          mimeType: canonicalEvidenceMime(meta.mimeType),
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
    // A future creation time would pin the import to the top of the
    // library forever; clamp it to now.
    const parsedCreatedAt = typeof meta?.createdAt === 'string' ? Date.parse(meta.createdAt) : NaN;
    const createdAt = Number.isNaN(parsedCreatedAt)
      ? undefined
      : new Date(Math.min(parsedCreatedAt, Date.now())).toISOString();
    // Importing the same file twice (double-click + import button, or
    // re-importing your own export) should not pile up duplicates:
    // same name + creation time + duration + event count + video size
    // is the same evidence. A deleted original simply re-imports.
    if (createdAt && Buffer.isBuffer(video)) {
      const name = sanitizeEvidenceName(
        typeof meta?.name === 'string' ? meta.name : '',
        '',
      );
      const eventCount = sanitizeEvents(Array.isArray(record?.events) ? record.events : []).length;
      for (const existing of this.list()) {
        if (existing.name === name
          && existing.createdAt === createdAt
          && existing.durationMs === cappedDuration(meta?.durationMs)
          && existing.eventCount === eventCount) {
          const existingVideo = this.readVideo(existing.id);
          if (existingVideo && existingVideo.length === video.length) {
            const found = this.get(existing.id);
            if (found) return found;
          }
        }
      }
    }
    return this.create({
      name: typeof meta?.name === 'string' ? meta.name : '',
      durationMs: typeof meta?.durationMs === 'number' ? meta.durationMs : 0,
      deviceId: typeof meta?.deviceId === 'string' ? meta.deviceId : null,
      mimeType: typeof meta?.mimeType === 'string' ? meta.mimeType : 'video/webm',
      events: Array.isArray(record?.events) ? record.events : [],
      video,
      createdAt,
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
    const mimeType = canonicalEvidenceMime(input.mimeType);
    const extension = mimeType === 'video/mp4' ? 'mp4' : 'webm';
    const videoFile = `video.${extension}`;
    const events = sanitizeEvents(input.events);
    const meta: EvidenceMeta = {
      id,
      name: sanitizeEvidenceName(input.name, `evidence-${id.slice(0, 8)}`),
      createdAt: input.createdAt ?? new Date().toISOString(),
      durationMs: cappedDuration(input.durationMs),
      deviceId: capped(input.deviceId, MAX_TITLE) ?? null,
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

  /** True when a path points inside the library folder. Export uses
   * this to refuse overwriting a stored evidence (video or sidecar)
   * with an exported file, which would corrupt the library entry. */
  containsPath(filePath: string): boolean {
    const base = resolve(this.baseDir);
    const target = resolve(filePath);
    return target === base || target.startsWith(base + sep);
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
