/**
 * Advanced evidence: a composed recording (device screen + live timeline)
 * plus its structured timeline, saved for later comparison.
 */

export type EvidenceEventKind = 'analytics' | 'endpoint' | 'error' | 'deeplink';

export interface EvidenceEvent {
  id: string;
  kind: EvidenceEventKind;
  /** Milliseconds relative to recording start (real occurrence time). */
  atMs: number;
  title: string;
  subtitle?: string;
  /** Analytics params, shown in full (no masking by design). */
  params?: Record<string, string>;
  source?: string;
  method?: string;
  path?: string;
  status?: number;
  durationMs?: number;
  mocked?: 'request' | 'response' | 'both' | null;
}

export interface EvidenceMeta {
  id: string;
  name: string;
  createdAt: string;
  durationMs: number;
  deviceId: string | null;
  eventCount: number;
  mimeType: string;
  videoFile: string;
}

export interface EvidenceRecord {
  meta: EvidenceMeta;
  events: EvidenceEvent[];
}

export type EvidenceSize = '720p' | '1080p';

export const EVIDENCE_SIZES: Record<EvidenceSize, { width: number; height: number; bitrate: number }> = {
  '720p': { width: 1280, height: 720, bitrate: 2_500_000 },
  '1080p': { width: 1920, height: 1080, bitrate: 5_000_000 },
};

export interface EvidenceConfig {
  size: EvidenceSize;
  analytics: boolean;
  endpoints: boolean;
  errors: boolean;
  deeplinks: boolean;
  filter: string;
}

export const DEFAULT_EVIDENCE_CONFIG: EvidenceConfig = {
  size: '720p',
  analytics: true,
  endpoints: true,
  errors: true,
  deeplinks: true,
  filter: '',
};

export function formatRelativeTime(ms: number): string {
  // Round to tenths first so 59.99s carries into the next minute instead
  // of rendering as "00:60.0".
  const totalTenths = Math.round(Math.max(0, Number.isFinite(ms) ? ms : 0) / 100);
  const tenths = totalTenths % 10;
  const totalSeconds = Math.floor(totalTenths / 10);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  const ss = `${String(seconds).padStart(2, '0')}.${tenths}`;
  const mm = String(minutes).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Burst pacing: events are recorded at their real occurrence time, but their
 * visual entry into the timeline respects a minimum interval so a burst
 * (e.g. several screen_view at once) does not flash past. When the queue
 * falls behind, the interval shrinks gradually so display lag stays close
 * to maxLagMs even for very large bursts (a 100-event burst fully drains
 * in about 5s instead of 11s). Returns display times in order.
 */
export function computeDisplayTimes(
  occurrenceMs: number[],
  options: { minIntervalMs?: number; maxLagMs?: number } = {},
): number[] {
  const minInterval = options.minIntervalMs ?? 600;
  const maxLag = options.maxLagMs ?? 3000;
  const display: number[] = [];
  let previous = -Infinity;
  for (const at of occurrenceMs) {
    let next = Math.max(at, Math.min(previous + minInterval, at + maxLag));
    if (next <= previous) next = previous + 20;
    display.push(next);
    previous = next;
  }
  return display;
}

/** Live pacing queue used while recording. */
export class EvidencePacingQueue {
  private queue: { event: EvidenceEvent; displayAtMs: number }[] = [];
  private lastScheduledMs = -Infinity;
  private readonly minIntervalMs: number;
  private readonly maxLagMs: number;

  constructor(options: { minIntervalMs?: number; maxLagMs?: number } = {}) {
    this.minIntervalMs = options.minIntervalMs ?? 600;
    this.maxLagMs = options.maxLagMs ?? 3000;
  }

  push(event: EvidenceEvent): void {
    let displayAtMs = Math.max(
      event.atMs,
      Math.min(this.lastScheduledMs + this.minIntervalMs, event.atMs + this.maxLagMs),
    );
    if (displayAtMs <= this.lastScheduledMs) displayAtMs = this.lastScheduledMs + 20;
    this.lastScheduledMs = displayAtMs;
    this.queue.push({ event, displayAtMs });
  }

  /** Events whose display time has arrived by nowMs; removes them. */
  drain(nowMs: number): EvidenceEvent[] {
    const ready: EvidenceEvent[] = [];
    while (this.queue.length > 0 && this.queue[0].displayAtMs <= nowMs) {
      ready.push(this.queue.shift()!.event);
    }
    return ready;
  }

  /** All queued events regardless of display time; used when recording
   * stops so the video's final frame shows everything the JSON sidecar
   * contains instead of silently dropping the paced tail. */
  drainAll(): EvidenceEvent[] {
    const all = this.queue.map((item) => item.event);
    this.queue = [];
    return all;
  }

  get waiting(): number {
    return this.queue.length;
  }
}

export function eventMatchesFilter(event: EvidenceEvent, filter: string): boolean {
  const needle = (typeof filter === 'string' ? filter : '').trim().toLowerCase();
  if (!needle) return true;
  const haystack = [
    event.title,
    event.subtitle ?? '',
    event.source ?? '',
    event.method ?? '',
    event.path ?? '',
    ...Object.entries(event.params ?? {}).flatMap(([k, v]) => [k, String(v)]),
  ].join(' ').toLowerCase();
  return haystack.includes(needle);
}

export function eventEnabledByConfig(event: EvidenceEvent, config: EvidenceConfig): boolean {
  const enabled = event.kind === 'analytics' ? config.analytics
    : event.kind === 'endpoint' ? config.endpoints
      : event.kind === 'error' ? config.errors
        : config.deeplinks;
  return enabled && eventMatchesFilter(event, config.filter);
}

/** Identity used to match events across two evidences. */
export function evidenceEventKey(event: EvidenceEvent): string {
  if (event.kind === 'endpoint') {
    // Query strings carry ids/timestamps that differ between runs of the
    // same flow; the route identity is method + path without query.
    const path = (event.path ?? event.title).split('?')[0];
    return `endpoint:${(event.method ?? '').toUpperCase()} ${path}`;
  }
  if (event.kind === 'error') {
    // Same tag, different failures should not match each other.
    const detail = (event.subtitle ?? '').split('\n')[0].slice(0, 80);
    return `error:${event.title}:${detail}`;
  }
  return `${event.kind}:${event.title}`;
}

export interface EvidenceComparison {
  /** Keys present in A but not B, and vice versa (by occurrence count). */
  onlyInA: Set<string>;
  onlyInB: Set<string>;
  /** Event ids (per side) that have no counterpart on the other side. */
  unmatchedA: Set<string>;
  unmatchedB: Set<string>;
}

export function compareEvidenceTimelines(
  a: EvidenceEvent[],
  b: EvidenceEvent[],
): EvidenceComparison {
  const countByKey = (events: EvidenceEvent[]) => {
    const map = new Map<string, number>();
    for (const e of events) map.set(evidenceEventKey(e), (map.get(evidenceEventKey(e)) ?? 0) + 1);
    return map;
  };
  const countsA = countByKey(a);
  const countsB = countByKey(b);
  const onlyInA = new Set([...countsA.keys()].filter((k) => !countsB.has(k)));
  const onlyInB = new Set([...countsB.keys()].filter((k) => !countsA.has(k)));

  // Occurrence-aware unmatched: the Nth occurrence matches the Nth on the
  // other side; extras beyond the other side's count are unmatched.
  const unmatched = (events: EvidenceEvent[], otherCounts: Map<string, number>) => {
    const seen = new Map<string, number>();
    const result = new Set<string>();
    for (const e of events) {
      const key = evidenceEventKey(e);
      const n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      if (n > (otherCounts.get(key) ?? 0)) result.add(e.id);
    }
    return result;
  };

  return {
    onlyInA,
    onlyInB,
    unmatchedA: unmatched(a, countsB),
    unmatchedB: unmatched(b, countsA),
  };
}
