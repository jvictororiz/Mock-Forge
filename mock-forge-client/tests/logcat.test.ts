import { describe, expect, it } from 'vitest';
import {
  extractAnalyticsEvent,
  parseBundleParams,
  parseLogcatLine,
  type LogcatEntry,
} from '../shared/logcat';

function entry(tag: string, message: string): LogcatEntry {
  return {
    id: 1,
    time: '12:00:00.000',
    pid: 1234,
    tid: 1234,
    level: 'D',
    tag,
    message,
    raw: `12-30 12:00:00.000  1234  1234 D ${tag}: ${message}`,
  };
}

describe('parseLogcatLine', () => {
  it('parses threadtime lines', () => {
    const parsed = parseLogcatLine(
      '12-30 19:54:01.123  4321  4400 I ActivityManager: Start proc 1234:com.example/u0a1',
      7,
    );
    expect(parsed).toMatchObject({
      id: 7,
      time: '19:54:01.123',
      pid: 4321,
      tid: 4400,
      level: 'I',
      tag: 'ActivityManager',
      message: 'Start proc 1234:com.example/u0a1',
    });
  });

  it('rejects buffer headers and noise', () => {
    expect(parseLogcatLine('--------- beginning of main', 1)).toBeNull();
    expect(parseLogcatLine('', 1)).toBeNull();
  });
});

describe('parseBundleParams', () => {
  it('parses flat and nested bundles', () => {
    expect(parseBundleParams('Bundle[{screen_name=Home, value=42}]')).toEqual({
      screen_name: 'Home',
      value: '42',
    });
    expect(
      parseBundleParams('Bundle[{item=Bundle[{id=7, name=Book}], total=10}]'),
    ).toEqual({ item: 'Bundle[{id=7, name=Book}]', total: '10' });
    expect(parseBundleParams('Bundle[{}]')).toEqual({});
  });
});

describe('extractAnalyticsEvent', () => {
  it('detects Firebase events with bundle params', () => {
    const event = extractAnalyticsEvent(
      entry(
        'FA',
        'Logging event: origin=app,name=screen_view,params=Bundle[{firebase_screen=Home, firebase_screen_class=MainActivity}]',
      ),
    );
    expect(event).toMatchObject({
      source: 'Firebase',
      name: 'screen_view',
      params: { firebase_screen: 'Home', firebase_screen_class: 'MainActivity' },
    });
  });

  it('detects Firebase events without params', () => {
    const event = extractAnalyticsEvent(
      entry('FA-SVC', 'Logging event: origin=auto,name=first_open'),
    );
    expect(event).toMatchObject({ source: 'Firebase', name: 'first_open', params: {} });
  });

  it('detects SDK JSON payloads by tag', () => {
    const event = extractAnalyticsEvent(
      entry('Amplitude', 'Log event: {"event_type":"purchase","event_properties":{"amount":10}}'),
    );
    expect(event).toMatchObject({
      source: 'Amplitude',
      name: 'purchase',
      params: { amount: '10' },
    });

    const named = extractAnalyticsEvent(
      entry('MixpanelAPI.Messages', '{"event":"checkout","properties":{"total":99,"currency":"BRL"}}'),
    );
    expect(named).toMatchObject({
      source: 'Mixpanel',
      name: 'checkout',
      params: { total: '99', currency: 'BRL' },
    });
  });

  it('detects generic analytics JSON without knowing the SDK', () => {
    const event = extractAnalyticsEvent(
      entry('MyAppAnalytics', '{"event_name":"add_to_cart","params":{"sku":"A1","qty":2}}'),
    );
    expect(event).toMatchObject({
      source: 'generic',
      name: 'add_to_cart',
      params: { sku: 'A1', qty: '2' },
    });
  });

  it('detects generic key=value events', () => {
    const event = extractAnalyticsEvent(
      entry('Telemetry', 'event=login_success method=google duration_ms=320'),
    );
    expect(event).toMatchObject({
      source: 'generic',
      name: 'login_success',
      params: { method: 'google', duration_ms: '320' },
    });
  });

  it('detects phrased events on analytics tags', () => {
    const event = extractAnalyticsEvent(
      entry('AnalyticsLogger', 'Tracking event: button_tapped, screen=Home'),
    );
    expect(event).toMatchObject({ source: 'generic', name: 'button_tapped' });
  });

  it('does not report SDK init/config/prose as events', () => {
    // Regression corpus: 7 of these used to be detected as events.
    const normal: Array<[string, string]> = [
      ['Amplitude', 'Initializing amplitude name=production apiKey=abc'],
      ['Braze', 'name=push_campaign opened=false'],
      ['Adjust', 'event token abc123 name=install'],
      ['Mixpanel', '{"name":"config","properties":{"debug":true}}'],
      ['App', 'analytics consent: {"type":"granted","name":"user"}'],
      ['EventLogger', 'logging event handler registered for click'],
      ['SomeTag', 'Quoting docs: Logging event: origin=app,name=fake_event'],
      ['Telemetry', 'event loop started, queue=0 workers=4'],
      ['MyApp', 'Failed to send event to server, retry=3'],
    ];
    for (const [tag, message] of normal) {
      expect(extractAnalyticsEvent(entry(tag, message)), `${tag}: ${message}`).toBeNull();
    }
  });

  it('ignores ordinary log lines', () => {
    expect(extractAnalyticsEvent(entry('OkHttp', '--> GET https://api.example.com/users'))).toBeNull();
    expect(extractAnalyticsEvent(entry('ActivityManager', 'Displayed com.example/.Main: +120ms'))).toBeNull();
    expect(extractAnalyticsEvent(entry('MyApp', '{"event_name":"x"}'))).toBeNull();
    expect(extractAnalyticsEvent(entry('FA', 'App measurement initialized'))).toBeNull();
  });
});
