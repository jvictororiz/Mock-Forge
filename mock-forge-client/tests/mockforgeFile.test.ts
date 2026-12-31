import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EvidenceRecord } from '../shared/evidence';
import {
  createStoredZip,
  crc32,
  MockforgeFileError,
  packMockforgeEvidence,
  readStoredZip,
  unpackMockforgeEvidence,
} from '../shared/mockforgeFile';
import { EvidenceStorage } from '../electron/services/EvidenceStorage';

const encoder = new TextEncoder();

// Binary payload with every byte value, repeated — proves the video
// survives byte-for-byte, not just as text.
const VIDEO = new Uint8Array(256 * 40);
for (let i = 0; i < VIDEO.length; i += 1) VIDEO[i] = i % 256;

const RECORD: EvidenceRecord = {
  meta: {
    id: 'original-id',
    name: 'evidence-checkout',
    createdAt: '2026-12-31T10:00:00.000Z',
    durationMs: 12345,
    deviceId: 'emulator-5554',
    eventCount: 2,
    mimeType: 'video/webm;codecs=vp9',
    videoFile: 'video.webm',
  },
  events: [
    {
      id: 'ev-1', kind: 'analytics', atMs: 100, title: 'screen_view',
      params: { screen: 'checkout', valor: 'R$ 99,80' },
    },
    {
      id: 'ev-2', kind: 'endpoint', atMs: 900, title: 'POST /payments → 200',
      method: 'POST', path: '/payments', status: 200, durationMs: 321, mocked: 'response',
    },
  ],
};

function zipOf(entries: { name: string; data: Uint8Array }[]): Uint8Array {
  return createStoredZip(entries, new Date('2026-12-31T10:00:00'));
}

function manifestEntry(overrides: Record<string, unknown> = {}): { name: string; data: Uint8Array } {
  return {
    name: 'manifest.json',
    data: encoder.encode(JSON.stringify({
      format: 'mockforge-evidence',
      version: 1,
      createdAt: '2026-12-31T10:00:00.000Z',
      evidence: { id: 'x', name: 'x', createdAt: '2026-12-31T10:00:00.000Z', durationMs: 1, eventCount: 0, mimeType: 'video/webm' },
      files: { evidence: 'evidence.json', video: 'video.webm' },
      ...overrides,
    })),
  };
}

describe('.mockforge format round-trip', () => {
  it('packs manifest + evidence + video and unpacks them byte-for-byte', () => {
    const packed = packMockforgeEvidence(RECORD, VIDEO, { appVersion: '0.9.1' });

    // It really is a zip container with the three documented entries.
    expect([...packed.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]); // PK\x03\x04
    expect(readStoredZip(packed).map((e) => e.name)).toEqual(['manifest.json', 'evidence.json', 'video.webm']);

    const unpacked = unpackMockforgeEvidence(packed);
    expect(unpacked.manifest.format).toBe('mockforge-evidence');
    expect(unpacked.manifest.version).toBe(1);
    expect(unpacked.manifest.appVersion).toBe('0.9.1');
    expect(unpacked.manifest.evidence.name).toBe('evidence-checkout');
    expect(unpacked.manifest.evidence.eventCount).toBe(2);
    expect(unpacked.record).toEqual(RECORD);
    expect(unpacked.video).toEqual(VIDEO);
    expect(unpacked.videoEntry).toBe('video.webm');
  });

  it('names the video entry video.mp4 for MP4 captures', () => {
    const record = { ...RECORD, meta: { ...RECORD.meta, mimeType: 'video/mp4', videoFile: 'video.mp4' } };
    const unpacked = unpackMockforgeEvidence(packMockforgeEvidence(record, VIDEO));
    expect(unpacked.videoEntry).toBe('video.mp4');
    expect(unpacked.video).toEqual(VIDEO);
  });

  it('crc32 matches the standard check value', () => {
    expect(crc32(encoder.encode('123456789'))).toBe(0xcbf43926);
  });

  it('refuses to pack an empty video', () => {
    expect(() => packMockforgeEvidence(RECORD, new Uint8Array(0))).toThrow(MockforgeFileError);
  });
});

describe('.mockforge corrupt / foreign rejection', () => {
  it('rejects bad magic / non-zip data', () => {
    expect(() => unpackMockforgeEvidence(encoder.encode('just some text, not a zip at all........')))
      .toThrowError(/Not a MockForge evidence file/);
    expect(() => unpackMockforgeEvidence(new Uint8Array(4)))
      .toThrowError(/Not a MockForge evidence file/);
  });

  it('rejects a truncated file', () => {
    const packed = packMockforgeEvidence(RECORD, VIDEO);
    expect(() => unpackMockforgeEvidence(packed.subarray(0, packed.length - 40))).toThrow(MockforgeFileError);
    expect(() => unpackMockforgeEvidence(packed.subarray(0, Math.floor(packed.length / 2)))).toThrow(MockforgeFileError);
  });

  it('rejects a flipped byte in the video (CRC mismatch)', () => {
    const packed = packMockforgeEvidence(RECORD, VIDEO).slice();
    // The video is the last entry's data, right before the central directory.
    const centralStart = packed.length - 22
      - readStoredZip(packed).reduce((sum, e) => sum + 46 + e.name.length, 0);
    packed[centralStart - 1] ^= 0xff;
    expect(() => unpackMockforgeEvidence(packed)).toThrowError(/checksum mismatch/);
  });

  it('rejects a zip without a manifest and a foreign manifest format', () => {
    const noManifest = zipOf([{ name: 'evidence.json', data: encoder.encode('{}') }]);
    expect(() => unpackMockforgeEvidence(noManifest)).toThrowError(/missing manifest/);

    const foreign = zipOf([
      manifestEntry({ format: 'someone-elses-format' }),
      { name: 'evidence.json', data: encoder.encode(JSON.stringify(RECORD)) },
      { name: 'video.webm', data: VIDEO },
    ]);
    expect(() => unpackMockforgeEvidence(foreign)).toThrowError(/unknown format/);
  });

  it('rejects a newer format version with an update hint', () => {
    const future = zipOf([
      manifestEntry({ version: 99 }),
      { name: 'evidence.json', data: encoder.encode(JSON.stringify(RECORD)) },
      { name: 'video.webm', data: VIDEO },
    ]);
    expect(() => unpackMockforgeEvidence(future)).toThrowError(/update MockForge/);
  });

  it('rejects missing video / evidence entries', () => {
    const noVideo = zipOf([
      manifestEntry(),
      { name: 'evidence.json', data: encoder.encode(JSON.stringify(RECORD)) },
    ]);
    expect(() => unpackMockforgeEvidence(noVideo)).toThrowError(/missing video\.webm/);

    const noEvidence = zipOf([manifestEntry(), { name: 'video.webm', data: VIDEO }]);
    expect(() => unpackMockforgeEvidence(noEvidence)).toThrowError(/missing evidence\.json/);
  });

  it('rejects unexpected extra entries and a manifest pointing elsewhere', () => {
    const extra = zipOf([
      manifestEntry(),
      { name: 'evidence.json', data: encoder.encode(JSON.stringify(RECORD)) },
      { name: 'video.webm', data: VIDEO },
      { name: 'payload.sh', data: encoder.encode('rm -rf /') },
    ]);
    expect(() => unpackMockforgeEvidence(extra)).toThrowError(/Unexpected entry/);

    const redirected = zipOf([
      manifestEntry({ files: { evidence: 'evidence.json', video: 'payload.sh' } }),
      { name: 'evidence.json', data: encoder.encode(JSON.stringify(RECORD)) },
      { name: 'payload.sh', data: VIDEO },
    ]);
    expect(() => unpackMockforgeEvidence(redirected)).toThrowError(/unexpected entries/);
  });

  it('rejects evidence.json without meta/timeline', () => {
    const broken = zipOf([
      manifestEntry(),
      { name: 'evidence.json', data: encoder.encode('{"hello":"world"}') },
      { name: 'video.webm', data: VIDEO },
    ]);
    expect(() => unpackMockforgeEvidence(broken)).toThrowError(/no meta\/timeline/);
  });
});

describe('.mockforge traversal rejection', () => {
  it.each(['../evil.webm', 'a/../../evil', '/etc/passwd', 'C:\\evil', 'dir\\evil', './video.webm', 'sub/video.webm/'])(
    'rejects unsafe entry name %s',
    (name) => {
      const packed = zipOf([
        manifestEntry(),
        { name: 'evidence.json', data: encoder.encode(JSON.stringify(RECORD)) },
        { name: 'video.webm', data: VIDEO },
        { name, data: encoder.encode('evil') },
      ]);
      expect(() => unpackMockforgeEvidence(packed)).toThrowError(/Unsafe entry name/);
    },
  );

  it('rejects duplicate entries', () => {
    const packed = zipOf([
      manifestEntry(),
      { name: 'evidence.json', data: encoder.encode(JSON.stringify(RECORD)) },
      { name: 'video.webm', data: VIDEO },
      { name: 'video.webm', data: VIDEO },
    ]);
    expect(() => unpackMockforgeEvidence(packed)).toThrowError(/Duplicate entry/);
  });
});

describe('.mockforge import into the library', () => {
  let base: string;
  let storage: EvidenceStorage;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'mockforge-import-test-'));
    storage = new EvidenceStorage(base);
  });
  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('export → unpack → import lands under a new id with video intact', () => {
    const saved = storage.save({
      name: RECORD.meta.name,
      durationMs: RECORD.meta.durationMs,
      deviceId: RECORD.meta.deviceId,
      mimeType: RECORD.meta.mimeType,
      events: RECORD.events,
      video: Buffer.from(VIDEO),
    });
    const packed = packMockforgeEvidence(saved, storage.readVideo(saved.meta.id)!);
    const unpacked = unpackMockforgeEvidence(packed);
    const imported = storage.importRecord(unpacked.record, Buffer.from(unpacked.video));

    expect(imported.meta.id).not.toBe(saved.meta.id);
    expect(imported.meta.name).toBe(saved.meta.name);
    expect(imported.meta.createdAt).toBe(saved.meta.createdAt);
    expect(imported.events).toEqual(saved.events);
    expect(readFileSync(storage.videoPath(imported.meta.id)!)).toEqual(Buffer.from(VIDEO));
    expect(storage.list().map((m) => m.id).sort()).toEqual([saved.meta.id, imported.meta.id].sort());
  });

  it('import sanitizes a hostile name and malformed events', () => {
    const hostile = {
      meta: { ...RECORD.meta, name: '../../etc/evil', durationMs: -1 },
      events: [
        { id: 'ev-1', kind: 'analytics', atMs: 0, title: 'ok' },
        { id: 'ev-2', kind: 'mystery', atMs: 0, title: 'nope' },
      ],
    } as unknown as EvidenceRecord;
    const imported = storage.importRecord(hostile, Buffer.from(VIDEO));
    expect(imported.meta.name).not.toContain('/');
    expect(imported.meta.durationMs).toBe(0);
    expect(imported.events).toHaveLength(1);
    expect(storage.videoPath(imported.meta.id)).toContain(imported.meta.id);
  });
});
