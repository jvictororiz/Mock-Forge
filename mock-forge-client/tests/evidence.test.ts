import { describe, expect, it } from 'vitest';
import {
  EvidencePacingQueue,
  compareEvidenceTimelines,
  computeDisplayTimes,
  eventEnabledByConfig,
  formatRelativeTime,
  type EvidenceEvent,
} from '../shared/evidence';

const ev = (id: string, atMs: number, title = 'screen_view', kind: EvidenceEvent['kind'] = 'analytics'): EvidenceEvent => ({
  id, atMs, title, kind,
});

describe('formatRelativeTime', () => {
  it('formats mm:ss.d', () => {
    expect(formatRelativeTime(0)).toBe('00:00.0');
    expect(formatRelativeTime(7300)).toBe('00:07.3');
    expect(formatRelativeTime(125400)).toBe('02:05.4');
  });
});

describe('computeDisplayTimes', () => {
  it('leaves normal flow untouched', () => {
    expect(computeDisplayTimes([0, 2000, 5000])).toEqual([0, 2000, 5000]);
  });

  it('paces a burst with a minimum interval', () => {
    const display = computeDisplayTimes([1000, 1000, 1000, 1000]);
    expect(display).toEqual([1000, 1600, 2200, 2800]);
  });

  it('caps display lag on a long burst', () => {
    const burst = Array.from({ length: 20 }, () => 0);
    const display = computeDisplayTimes(burst);
    // First events paced at 600ms, then acceleration keeps lag near 3s.
    expect(display[0]).toBe(0);
    expect(display[5]).toBe(3000);
    expect(display[19]).toBeLessThanOrEqual(3000 + 14 * 20);
    for (let i = 1; i < display.length; i += 1) {
      expect(display[i]).toBeGreaterThan(display[i - 1]);
    }
  });
});

describe('EvidencePacingQueue', () => {
  it('drains in order as display times arrive', () => {
    const queue = new EvidencePacingQueue();
    queue.push(ev('a', 0));
    queue.push(ev('b', 0));
    queue.push(ev('c', 0));
    expect(queue.waiting).toBe(3);
    expect(queue.drain(0).map((e) => e.id)).toEqual(['a']);
    expect(queue.drain(599)).toEqual([]);
    expect(queue.drain(600).map((e) => e.id)).toEqual(['b']);
    expect(queue.drain(5000).map((e) => e.id)).toEqual(['c']);
    expect(queue.waiting).toBe(0);
  });
});

describe('eventEnabledByConfig', () => {
  const config = { size: '720p' as const, analytics: true, endpoints: false, errors: true, deeplinks: true, filter: 'checkout' };
  it('respects source toggles and filter', () => {
    expect(eventEnabledByConfig(ev('1', 0, 'begin_checkout'), config)).toBe(true);
    expect(eventEnabledByConfig(ev('2', 0, 'screen_view'), config)).toBe(false);
    expect(eventEnabledByConfig(
      { id: '3', kind: 'endpoint', atMs: 0, title: 'POST /checkout', method: 'POST', path: '/checkout' },
      config,
    )).toBe(false);
  });
});

describe('compareEvidenceTimelines', () => {
  it('highlights events only on one side, occurrence-aware', () => {
    const a = [ev('a1', 0, 'screen_view'), ev('a2', 100, 'screen_view'), ev('a3', 200, 'purchase')];
    const b = [ev('b1', 0, 'screen_view'), ev('b2', 150, 'add_to_cart')];
    const result = compareEvidenceTimelines(a, b);
    expect(result.onlyInA).toEqual(new Set(['analytics:purchase']));
    expect(result.onlyInB).toEqual(new Set(['analytics:add_to_cart']));
    // Second screen_view in A has no counterpart in B.
    expect(result.unmatchedA).toEqual(new Set(['a2', 'a3']));
    expect(result.unmatchedB).toEqual(new Set(['b2']));
  });

  it('matches endpoints by method and path', () => {
    const a: EvidenceEvent[] = [{ id: 'a1', kind: 'endpoint', atMs: 0, title: 'GET /users', method: 'GET', path: '/users' }];
    const b: EvidenceEvent[] = [{ id: 'b1', kind: 'endpoint', atMs: 0, title: 'GET /users → 200', method: 'GET', path: '/users' }];
    const result = compareEvidenceTimelines(a, b);
    expect(result.unmatchedA.size).toBe(0);
    expect(result.unmatchedB.size).toBe(0);
  });
});

describe('formatRelativeTime edge cases', () => {
  it('carries rounded tenths into the next minute', () => {
    expect(formatRelativeTime(59_999)).toBe('01:00.0');
    expect(formatRelativeTime(59_949)).toBe('00:59.9');
  });
  it('formats hours and survives NaN/negative', () => {
    expect(formatRelativeTime(3_723_400)).toBe('1:02:03.4');
    expect(formatRelativeTime(Number.NaN)).toBe('00:00.0');
    expect(formatRelativeTime(-500)).toBe('00:00.0');
  });
});

describe('pacing huge burst', () => {
  it('drains 100 simultaneous events in about 5s, monotonic', () => {
    const display = computeDisplayTimes(Array.from({ length: 100 }, () => 0));
    expect(display[99]).toBeLessThanOrEqual(5000);
    for (let i = 1; i < display.length; i += 1) {
      expect(display[i]).toBeGreaterThan(display[i - 1]);
    }
  });
  it('drainAll flushes the paced tail on stop', () => {
    const queue = new EvidencePacingQueue();
    queue.push(ev('a', 0));
    queue.push(ev('b', 0));
    queue.push(ev('c', 0));
    expect(queue.drain(0).map((e) => e.id)).toEqual(['a']);
    expect(queue.drainAll().map((e) => e.id)).toEqual(['b', 'c']);
    expect(queue.waiting).toBe(0);
  });
});

describe('compare matching refinements', () => {
  it('matches endpoints ignoring query string and method case', () => {
    const a: EvidenceEvent[] = [{ id: 'a1', kind: 'endpoint', atMs: 0, title: 'GET /search', method: 'GET', path: '/search?q=one&ts=1' }];
    const b: EvidenceEvent[] = [{ id: 'b1', kind: 'endpoint', atMs: 0, title: 'GET /search', method: 'get', path: '/search?q=two&ts=2' }];
    const result = compareEvidenceTimelines(a, b);
    expect(result.unmatchedA.size).toBe(0);
    expect(result.unmatchedB.size).toBe(0);
  });
  it('does not match different errors sharing a tag', () => {
    const a: EvidenceEvent[] = [{ id: 'a1', kind: 'error', atMs: 0, title: 'AndroidRuntime', subtitle: 'FATAL: null pointer' }];
    const b: EvidenceEvent[] = [{ id: 'b1', kind: 'error', atMs: 0, title: 'AndroidRuntime', subtitle: 'FATAL: out of memory' }];
    const result = compareEvidenceTimelines(a, b);
    expect(result.unmatchedA).toEqual(new Set(['a1']));
    expect(result.unmatchedB).toEqual(new Set(['b1']));
  });
  it('handles empty and one-sided timelines', () => {
    expect(compareEvidenceTimelines([], []).unmatchedA.size).toBe(0);
    const result = compareEvidenceTimelines([ev('a1', 0)], []);
    expect(result.unmatchedA).toEqual(new Set(['a1']));
    expect(result.unmatchedB.size).toBe(0);
  });
});
