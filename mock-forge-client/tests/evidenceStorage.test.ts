import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EvidenceStorage } from '../electron/services/EvidenceStorage';

let base: string;
let storage: EvidenceStorage;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'mockforge-evidence-test-'));
  storage = new EvidenceStorage(base);
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

function plant(id: string, contents: string, video = true): void {
  const dir = join(base, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'evidence.json'), contents, 'utf8');
  if (video) writeFileSync(join(dir, 'video.webm'), Buffer.from([1, 2, 3]));
}

const validRecord = (id: string) => JSON.stringify({
  meta: {
    id, name: 'evidence-x', createdAt: '2026-12-31T10:00:00.000Z',
    durationMs: 5000, deviceId: 'dev', eventCount: 99,
    mimeType: 'video/webm', videoFile: 'video.webm',
  },
  events: [{ id: 'ev-1', kind: 'analytics', atMs: 100, title: 'screen_view', params: { screen: 'home' } }],
});

describe('EvidenceStorage corruption resilience', () => {
  it('one corrupted evidence does not break the whole list', () => {
    plant('good-one', validRecord('good-one'));
    plant('broken-json', '{not json');
    plant('missing-meta-fields', JSON.stringify({ meta: { id: 'missing-meta-fields' }, events: [] }));
    const metas = storage.list();
    expect(metas.map((m) => m.id).sort()).toEqual(['good-one', 'missing-meta-fields']);
    // eventCount is recomputed, not trusted from disk.
    expect(metas.find((m) => m.id === 'good-one')?.eventCount).toBe(1);
    // Missing createdAt is normalized instead of crashing the sort.
    expect(metas.find((m) => m.id === 'missing-meta-fields')?.createdAt).toBeTruthy();
  });

  it('rejects meta.id that does not match the folder', () => {
    plant('folder-a', validRecord('folder-b'));
    expect(storage.get('folder-a')).toBeNull();
    expect(storage.list()).toEqual([]);
  });

  it('sanitizes malformed events instead of crashing the renderer', () => {
    plant('messy', JSON.stringify({
      meta: { id: 'messy', name: '../evil/name', createdAt: '2026-12-31T10:00:00.000Z', durationMs: -5, mimeType: 42, videoFile: '../../etc/passwd' },
      events: [
        { id: 'dup', kind: 'analytics', atMs: 0, title: 'ok', params: { a: 1, b: { nested: true }, c: 'x' } },
        { id: 'dup', kind: 'endpoint', atMs: 'soon', title: 'GET /x', status: '200' },
        { kind: 'mystery', atMs: 0, title: 'nope' },
        null,
        { kind: 'error', atMs: 5 },
      ],
    }));
    const record = storage.get('messy');
    expect(record).not.toBeNull();
    expect(record!.events).toHaveLength(2);
    expect(new Set(record!.events.map((e) => e.id)).size).toBe(2);
    expect(record!.events[0].params).toEqual({ a: '1', c: 'x' });
    expect(record!.events[1].atMs).toBe(0);
    expect(record!.events[1].status).toBeUndefined();
    expect(record!.meta.name).not.toContain('/');
    expect(record!.meta.durationMs).toBe(0);
    expect(record!.meta.videoFile).toBe('passwd');
    // videoPath stays inside the evidence folder and requires the file.
    expect(storage.videoPath('messy')).toBeNull();
  });
});

describe('EvidenceStorage traversal guards', () => {
  it('rejects traversal and absolute ids everywhere', () => {
    plant('real-one', validRecord('real-one'));
    for (const id of ['../real-one', '..', '/etc', 'real-one/../real-one', 'real one', '']) {
      expect(storage.get(id)).toBeNull();
      expect(storage.delete(id)).toBe(false);
      expect(storage.videoPath(id)).toBeNull();
    }
    expect(storage.get('real-one')).not.toBeNull();
  });

  it('delete on a planted symlink removes only the link', () => {
    const outside = mkdtempSync(join(tmpdir(), 'mockforge-evidence-outside-'));
    writeFileSync(join(outside, 'keep.txt'), 'keep');
    symlinkSync(outside, join(base, 'linked'));
    expect(storage.delete('linked')).toBe(true);
    expect(existsSync(join(outside, 'keep.txt'))).toBe(true);
    rmSync(outside, { recursive: true, force: true });
  });

  it('missing video file yields null videoPath but keeps the record', () => {
    plant('no-video', validRecord('no-video'), false);
    expect(storage.get('no-video')).not.toBeNull();
    expect(storage.videoPath('no-video')).toBeNull();
  });
});

describe('EvidenceStorage save validation', () => {
  it('rejects empty video and non-array events without leaving folders', () => {
    expect(() => storage.save({
      name: 'x', durationMs: 1, deviceId: null, mimeType: 'video/webm',
      events: [], video: Buffer.alloc(0),
    })).toThrow();
    expect(() => storage.save({
      name: 'x', durationMs: 1, deviceId: null, mimeType: 'video/webm',
      events: null as never, video: Buffer.from([1]),
    })).toThrow();
    expect(storage.list()).toEqual([]);
  });

  it('round-trips a saved evidence and sanitizes the name', () => {
    const record = storage.save({
      name: '../../etc/evidence', durationMs: 1234, deviceId: 'dev',
      mimeType: 'video/webm;codecs=vp9',
      events: [{ id: 'ev-1', kind: 'endpoint', atMs: 10, title: 'GET /x', method: 'GET', path: '/x', status: 0 }],
      video: Buffer.from([9, 9, 9]),
    });
    expect(record.meta.name).not.toContain('/');
    expect(storage.get(record.meta.id)?.events[0].status).toBe(0);
    expect(storage.videoPath(record.meta.id)).toContain(record.meta.id);
    expect(storage.delete(record.meta.id)).toBe(true);
    expect(storage.get(record.meta.id)).toBeNull();
  });
});
