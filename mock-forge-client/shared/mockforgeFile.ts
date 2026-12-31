/**
 * `.mockforge` evidence file format.
 *
 * A plain ZIP container (stored / no compression — the payload is an
 * already-compressed WebM video, so deflate would buy nothing) holding:
 *
 *   manifest.json  { format: 'mockforge-evidence', version: 1, ... }
 *   evidence.json  the EvidenceRecord (meta + structured timeline)
 *   video.webm     the composed recording (video.mp4 for MP4 captures)
 *
 * Only MockForge reads this format; the video alone stays shareable as a
 * plain .webm export. There is no zip dependency in the app, so this file
 * carries a minimal stored-zip writer/reader with CRC32. The reader is
 * strict on purpose: a .mockforge file comes from someone else, so every
 * structural claim (offsets, sizes, CRCs, entry names) is verified before
 * anything is extracted into the evidence library.
 */

import type { EvidenceRecord } from './evidence';

export const MOCKFORGE_FILE_EXTENSION = 'mockforge';
export const MOCKFORGE_EVIDENCE_FORMAT = 'mockforge-evidence';
export const MOCKFORGE_EVIDENCE_VERSION = 1;

/** Sanity limits: a 1080p evidence runs ~5 Mbit/s, so 1 GiB ≈ 28 minutes. */
export const MOCKFORGE_MAX_FILE_BYTES = 1024 * 1024 * 1024;
export const MOCKFORGE_MAX_JSON_BYTES = 32 * 1024 * 1024;
export const MOCKFORGE_MAX_ENTRIES = 32;

export type MockforgeFileErrorCode =
  | 'not-a-mockforge-file'
  | 'corrupt'
  | 'unsupported-version'
  | 'missing-entry'
  | 'unsafe-entry'
  | 'too-large';

export class MockforgeFileError extends Error {
  constructor(
    readonly code: MockforgeFileErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'MockforgeFileError';
  }
}

export interface MockforgeEvidenceManifest {
  format: typeof MOCKFORGE_EVIDENCE_FORMAT;
  version: number;
  createdAt: string;
  appVersion?: string;
  evidence: {
    id: string;
    name: string;
    createdAt: string;
    durationMs: number;
    eventCount: number;
    mimeType: string;
  };
  files: {
    evidence: string;
    video: string;
  };
}

export interface UnpackedMockforgeEvidence {
  manifest: MockforgeEvidenceManifest;
  record: EvidenceRecord;
  video: Uint8Array;
  videoEntry: string;
}

// ---------------------------------------------------------------- CRC32

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------- writer

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

const LOCAL_HEADER_SIG = 0x04034b50;
const CENTRAL_HEADER_SIG = 0x02014b50;
const END_OF_CENTRAL_SIG = 0x06054b50;
const UTF8_FLAG = 0x0800;

function dosDateTime(date: Date): { time: number; day: number } {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/**
 * Minimal stored (uncompressed) ZIP writer. Low-level on purpose: it
 * writes whatever entry names it is given; `readStoredZip` is the strict
 * side. `packMockforgeEvidence` only ever passes fixed safe names.
 */
export function createStoredZip(entries: ZipEntryInput[], now = new Date()): Uint8Array {
  const encoder = new TextEncoder();
  const { time, day } = dosDateTime(now);
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const crc = crc32(entry.data);
    const size = entry.data.length;

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, LOCAL_HEADER_SIG, true);
    local.setUint16(4, 20, true); // version needed
    local.setUint16(6, UTF8_FLAG, true);
    local.setUint16(8, 0, true); // method: stored
    local.setUint16(10, time, true);
    local.setUint16(12, day, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true); // compressed
    local.setUint32(22, size, true); // uncompressed
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true); // extra length
    chunks.push(new Uint8Array(local.buffer), nameBytes, entry.data);

    const header = new DataView(new ArrayBuffer(46));
    header.setUint32(0, CENTRAL_HEADER_SIG, true);
    header.setUint16(4, 20, true); // version made by
    header.setUint16(6, 20, true); // version needed
    header.setUint16(8, UTF8_FLAG, true);
    header.setUint16(10, 0, true);
    header.setUint16(12, time, true);
    header.setUint16(14, day, true);
    header.setUint32(16, crc, true);
    header.setUint32(20, size, true);
    header.setUint32(24, size, true);
    header.setUint16(28, nameBytes.length, true);
    // extra/comment/disk/attrs stay zero
    header.setUint32(42, offset, true);
    central.push(new Uint8Array(header.buffer), nameBytes);

    offset += 30 + nameBytes.length + size;
  }

  const centralSize = central.reduce((sum, chunk) => sum + chunk.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, END_OF_CENTRAL_SIG, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);

  const out = new Uint8Array(offset + centralSize + 22);
  let pos = 0;
  for (const chunk of [...chunks, ...central, new Uint8Array(end.buffer)]) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}

// ---------------------------------------------------------------- reader

function corrupt(message: string): MockforgeFileError {
  return new MockforgeFileError('corrupt', message);
}

/**
 * Entry names must be plain relative file names. Anything that could
 * escape the extraction folder (../, absolute paths, drive letters,
 * backslashes, NUL) or hide in subdirectories is rejected outright —
 * a valid .mockforge file only contains flat, fixed names.
 */
function assertSafeEntryName(name: string): void {
  const unsafe = !name
    || name.length > 255
    || name.includes('\\')
    || name.includes('\0')
    || name.startsWith('/')
    || /^[a-zA-Z]:/.test(name)
    || name.split('/').some((part) => part === '' || part === '.' || part === '..');
  if (unsafe) {
    throw new MockforgeFileError('unsafe-entry', `Unsafe entry name in .mockforge file: ${JSON.stringify(name)}`);
  }
}

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

/**
 * Strict stored-zip reader: locates the end-of-central-directory record,
 * walks the central directory, then verifies each local header, data
 * bounds and CRC32. Compressed entries, ZIP64, encryption, data
 * descriptors, duplicates and size claims beyond the file are rejected.
 */
export function readStoredZip(input: Uint8Array): ZipEntry[] {
  if (input.length > MOCKFORGE_MAX_FILE_BYTES) {
    throw new MockforgeFileError('too-large', 'File is too large to be a MockForge evidence');
  }
  if (input.length < 22) {
    throw new MockforgeFileError('not-a-mockforge-file', 'Not a MockForge evidence file (too small)');
  }
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);

  // Find the end-of-central-directory record (comment up to 64 KiB).
  let eocd = -1;
  const scanFloor = Math.max(0, input.length - 22 - 0xffff);
  for (let at = input.length - 22; at >= scanFloor; at -= 1) {
    if (u32(at) === END_OF_CENTRAL_SIG && at + 22 + u16(at + 20) === input.length) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) {
    throw new MockforgeFileError('not-a-mockforge-file', 'Not a MockForge evidence file (no zip directory)');
  }
  if (u16(eocd + 4) !== 0 || u16(eocd + 6) !== 0 || u16(eocd + 8) !== u16(eocd + 10)) {
    throw corrupt('Multi-disk .mockforge files are not supported');
  }
  const entryCount = u16(eocd + 10);
  const centralSize = u32(eocd + 12);
  const centralOffset = u32(eocd + 16);
  if (entryCount === 0 || entryCount > MOCKFORGE_MAX_ENTRIES) {
    throw corrupt('Invalid entry count in .mockforge file');
  }
  if (centralOffset > eocd || centralSize !== eocd - centralOffset) {
    throw corrupt('Corrupt .mockforge file (directory out of bounds)');
  }

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  // Data ranges must not overlap: without this, many entries can alias
  // one large region and each slice() copies it, so a small crafted
  // file expands to entries x file-size in memory before the
  // unexpected-entry check in unpack ever runs.
  const dataRanges: { start: number; end: number }[] = [];
  let at = centralOffset;
  for (let i = 0; i < entryCount; i += 1) {
    if (at + 46 > eocd || u32(at) !== CENTRAL_HEADER_SIG) {
      throw corrupt('Corrupt .mockforge file (bad directory entry)');
    }
    const flags = u16(at + 8);
    const method = u16(at + 10);
    const crc = u32(at + 16);
    const compressedSize = u32(at + 20);
    const size = u32(at + 24);
    const nameLength = u16(at + 28);
    const extraLength = u16(at + 30);
    const commentLength = u16(at + 32);
    const localOffset = u32(at + 42);
    if (at + 46 + nameLength + extraLength + commentLength > eocd) {
      throw corrupt('Corrupt .mockforge file (directory entry overruns file)');
    }
    let name: string;
    try {
      name = decoder.decode(input.subarray(at + 46, at + 46 + nameLength));
    } catch {
      throw corrupt('Corrupt .mockforge file (entry name is not valid UTF-8)');
    }
    assertSafeEntryName(name);
    if (seen.has(name)) throw corrupt(`Duplicate entry in .mockforge file: ${name}`);
    seen.add(name);
    if (flags & 0x0001) throw corrupt('Encrypted entries are not supported in .mockforge files');
    if (flags & 0x0008) throw corrupt('Data descriptors are not supported in .mockforge files');
    if (method !== 0) throw corrupt(`Unsupported compression in .mockforge file (entry ${name})`);
    if (compressedSize !== size) throw corrupt(`Corrupt .mockforge file (size mismatch for ${name})`);
    if (size > MOCKFORGE_MAX_FILE_BYTES) {
      throw new MockforgeFileError('too-large', `Entry ${name} is too large`);
    }

    // Verify the local header the central directory points at.
    if (localOffset + 30 > centralOffset || u32(localOffset) !== LOCAL_HEADER_SIG) {
      throw corrupt(`Corrupt .mockforge file (bad local header for ${name})`);
    }
    const localNameLength = u16(localOffset + 26);
    const localExtraLength = u16(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + size;
    if (dataEnd > centralOffset) {
      throw corrupt(`Truncated .mockforge file (entry ${name} overruns the file)`);
    }
    if (dataRanges.some((range) => dataStart < range.end && range.start < dataEnd)) {
      throw corrupt(`Corrupt .mockforge file (overlapping entries at ${name})`);
    }
    dataRanges.push({ start: localOffset, end: dataEnd });
    let localName: string;
    try {
      localName = decoder.decode(input.subarray(localOffset + 30, localOffset + 30 + localNameLength));
    } catch {
      throw corrupt('Corrupt .mockforge file (entry name is not valid UTF-8)');
    }
    if (localName !== name || u16(localOffset + 8) !== 0
      || (u16(localOffset + 6) & 0x0009) !== 0
      || u32(localOffset + 14) !== crc
      || u32(localOffset + 18) !== size || u32(localOffset + 22) !== size) {
      throw corrupt(`Corrupt .mockforge file (header mismatch for ${name})`);
    }
    const data = input.slice(dataStart, dataEnd);
    if (crc32(data) !== crc) {
      throw corrupt(`Corrupt .mockforge file (checksum mismatch for ${name})`);
    }
    entries.push({ name, data });
    at += 46 + nameLength + extraLength + commentLength;
  }
  if (at !== eocd) {
    throw corrupt('Corrupt .mockforge file (directory size mismatch)');
  }
  return entries;
}

// ------------------------------------------------------- evidence pack/unpack

export function videoEntryName(mimeType: string): string {
  return mimeType.includes('mp4') ? 'video.mp4' : 'video.webm';
}

export function packMockforgeEvidence(
  record: EvidenceRecord,
  video: Uint8Array,
  options: { appVersion?: string; now?: Date } = {},
): Uint8Array {
  if (!video || video.length === 0) {
    throw new MockforgeFileError('corrupt', 'Evidence video is empty');
  }
  if (video.length > MOCKFORGE_MAX_FILE_BYTES) {
    // Also keeps every offset/size inside uint32: this writer has no
    // ZIP64, so a >4 GiB entry would silently wrap its size fields.
    throw new MockforgeFileError('too-large', 'Evidence video is too large to save as .mockforge');
  }
  const now = options.now ?? new Date();
  const videoEntry = videoEntryName(record.meta.mimeType);
  const manifest: MockforgeEvidenceManifest = {
    format: MOCKFORGE_EVIDENCE_FORMAT,
    version: MOCKFORGE_EVIDENCE_VERSION,
    createdAt: now.toISOString(),
    ...(options.appVersion ? { appVersion: options.appVersion } : {}),
    evidence: {
      id: record.meta.id,
      name: record.meta.name,
      createdAt: record.meta.createdAt,
      durationMs: record.meta.durationMs,
      eventCount: record.events.length,
      mimeType: record.meta.mimeType,
    },
    files: { evidence: 'evidence.json', video: videoEntry },
  };
  const encoder = new TextEncoder();
  // The file is meant to be shared: the recorder's device id (often a
  // hardware serial / Wi-Fi ADB address) does not travel with it.
  const sharedRecord: EvidenceRecord = {
    ...record,
    meta: { ...record.meta, deviceId: null },
  };
  return createStoredZip([
    { name: 'manifest.json', data: encoder.encode(JSON.stringify(manifest, null, 2)) },
    { name: 'evidence.json', data: encoder.encode(JSON.stringify(sharedRecord, null, 2)) },
    { name: videoEntry, data: video },
  ], now);
}

function parseJsonEntry(entry: ZipEntry, label: string): unknown {
  if (entry.data.length > MOCKFORGE_MAX_JSON_BYTES) {
    throw new MockforgeFileError('too-large', `${label} in .mockforge file is too large`);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(entry.data));
  } catch {
    throw corrupt(`Corrupt .mockforge file (${label} is not valid JSON)`);
  }
}

export function unpackMockforgeEvidence(input: Uint8Array): UnpackedMockforgeEvidence {
  const entries = readStoredZip(input);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));

  const manifestEntry = byName.get('manifest.json');
  if (!manifestEntry) {
    throw new MockforgeFileError('not-a-mockforge-file', 'Not a MockForge evidence file (missing manifest.json)');
  }
  const manifest = parseJsonEntry(manifestEntry, 'manifest.json') as Partial<MockforgeEvidenceManifest> | null;
  if (!manifest || typeof manifest !== 'object' || manifest.format !== MOCKFORGE_EVIDENCE_FORMAT) {
    throw new MockforgeFileError('not-a-mockforge-file', 'Not a MockForge evidence file (unknown format)');
  }
  if (typeof manifest.version !== 'number' || !Number.isInteger(manifest.version) || manifest.version < 1) {
    throw corrupt('Corrupt .mockforge file (invalid format version)');
  }
  if (manifest.version > MOCKFORGE_EVIDENCE_VERSION) {
    throw new MockforgeFileError(
      'unsupported-version',
      `This .mockforge file uses format version ${manifest.version}; update MockForge to open it`,
    );
  }
  const evidenceName = manifest.files?.evidence;
  const videoName = manifest.files?.video;
  if (evidenceName !== 'evidence.json' || (videoName !== 'video.webm' && videoName !== 'video.mp4')) {
    throw corrupt('Corrupt .mockforge file (manifest points at unexpected entries)');
  }
  for (const entry of entries) {
    if (entry.name !== 'manifest.json' && entry.name !== evidenceName && entry.name !== videoName) {
      throw new MockforgeFileError('not-a-mockforge-file', `Unexpected entry in .mockforge file: ${entry.name}`);
    }
  }
  const evidenceEntry = byName.get(evidenceName);
  if (!evidenceEntry) {
    throw new MockforgeFileError('missing-entry', 'Corrupt .mockforge file (missing evidence.json)');
  }
  const videoEntry = byName.get(videoName);
  if (!videoEntry || videoEntry.data.length === 0) {
    throw new MockforgeFileError('missing-entry', `Corrupt .mockforge file (missing ${videoName})`);
  }
  // The video entry must actually be the container its name claims;
  // otherwise a crafted file imports fine and only fails in the player.
  const videoBytes = videoEntry.data;
  const isWebm = videoBytes.length >= 4
    && videoBytes[0] === 0x1a && videoBytes[1] === 0x45
    && videoBytes[2] === 0xdf && videoBytes[3] === 0xa3;
  const isMp4 = videoBytes.length >= 8
    && String.fromCharCode(...videoBytes.subarray(4, 8)) === 'ftyp';
  if ((videoName === 'video.webm' && !isWebm) || (videoName === 'video.mp4' && !isMp4)) {
    throw corrupt(`Corrupt .mockforge file (${videoName} is not a ${videoName.endsWith('mp4') ? 'MP4' : 'WebM'} video)`);
  }
  const record = parseJsonEntry(evidenceEntry, 'evidence.json') as Partial<EvidenceRecord> | null;
  if (!record || typeof record !== 'object'
    || !record.meta || typeof record.meta !== 'object'
    || !Array.isArray(record.events)) {
    throw corrupt('Corrupt .mockforge file (evidence.json has no meta/timeline)');
  }
  return {
    manifest: manifest as MockforgeEvidenceManifest,
    record: record as EvidenceRecord,
    video: videoEntry.data,
    videoEntry: videoName,
  };
}
