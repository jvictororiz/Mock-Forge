import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { homedir } from 'os';
import { basename, join } from 'path';
import { randomUUID } from 'crypto';
import type { EvidenceEvent, EvidenceMeta, EvidenceRecord } from '../../shared/evidence';

const EVIDENCES_DIR = join(homedir(), '.mockforge', 'evidences');

function isSafeId(id: string): boolean {
  return /^[a-zA-Z0-9-]+$/.test(id);
}

/**
 * Advanced evidence library: one folder per evidence under
 * ~/.mockforge/evidences/<id>/ with video.webm and evidence.json
 * (meta + structured timeline sidecar).
 */
export class EvidenceStorage {
  private dirFor(id: string): string | null {
    if (!isSafeId(id)) return null;
    return join(EVIDENCES_DIR, id);
  }

  list(): EvidenceMeta[] {
    if (!existsSync(EVIDENCES_DIR)) return [];
    const metas: EvidenceMeta[] = [];
    for (const entry of readdirSync(EVIDENCES_DIR, { withFileTypes: true })) {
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
      if (!parsed?.meta?.id || !Array.isArray(parsed.events)) return null;
      return parsed;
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
    const id = randomUUID();
    const extension = input.mimeType.includes('mp4') ? 'mp4' : 'webm';
    const videoFile = `video.${extension}`;
    const meta: EvidenceMeta = {
      id,
      name: input.name,
      createdAt: new Date().toISOString(),
      durationMs: input.durationMs,
      deviceId: input.deviceId,
      eventCount: input.events.length,
      mimeType: input.mimeType,
      videoFile,
    };
    const dir = join(EVIDENCES_DIR, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, videoFile), input.video);
    const record: EvidenceRecord = { meta, events: input.events };
    writeFileSync(join(dir, 'evidence.json'), JSON.stringify(record, null, 2), 'utf8');
    return record;
  }

  delete(id: string): boolean {
    const dir = this.dirFor(id);
    if (!dir || !existsSync(dir)) return false;
    rmSync(dir, { recursive: true, force: true });
    return true;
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
}

export const evidenceStorage = new EvidenceStorage();
