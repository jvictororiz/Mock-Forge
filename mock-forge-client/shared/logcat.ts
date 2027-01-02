/**
 * Logcat parsing and analytics-event detection.
 *
 * Analytics SDKs each log in their own dialect, and plenty of apps log
 * their own events with no SDK at all. Detection therefore works in
 * layers: known SDK signatures first (Firebase/GA4, Amplitude,
 * Mixpanel, Segment, AppsFlyer, Adjust, Braze, CleverTap), then a
 * generic heuristic that looks for an event name plus structured
 * params (JSON or key=value pairs) in tags/messages that mention
 * analytics, tracking, telemetry or events.
 */

export type LogcatLevel = 'V' | 'D' | 'I' | 'W' | 'E' | 'F' | 'S';

export interface LogcatEntry {
  id: number;
  /** HH:MM:SS.mmm as printed by logcat threadtime. */
  time: string;
  pid: number;
  tid: number;
  level: LogcatLevel;
  tag: string;
  message: string;
  raw: string;
}

export interface AnalyticsEvent {
  /** Detected SDK or 'generic'. */
  source: string;
  name: string;
  params: Record<string, string>;
  entryId: number;
  time: string;
  tag: string;
  raw: string;
}

const THREADTIME =
  /^(\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2}\.\d{3})\s+(\d+)\s+(\d+)\s+([VDIWEFS])\s+([^:]+?)\s*:\s?(.*)$/;

export function parseLogcatLine(line: string, id: number): LogcatEntry | null {
  const match = THREADTIME.exec(line);
  if (!match) return null;
  return {
    id,
    time: match[2],
    pid: Number(match[3]),
    tid: Number(match[4]),
    level: match[5] as LogcatLevel,
    tag: match[6].trim(),
    message: match[7],
    raw: line,
  };
}

/** Parse an Android Bundle printout: Bundle[{key=value, nested=Bundle[{...}]}] */
export function parseBundleParams(text: string): Record<string, string> {
  const params: Record<string, string> = {};
  const inner = text.replace(/^Bundle\[\{/, '').replace(/\}\]$/, '');
  if (!inner.trim()) return params;

  let depth = 0;
  let current = '';
  const parts: string[] = [];
  for (const char of inner) {
    if (char === '[' || char === '{') depth += 1;
    if (char === ']' || char === '}') depth -= 1;
    if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  if (current) parts.push(current);

  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key) params[key] = value;
  }
  return params;
}

function tryParseJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function flattenParams(
  obj: Record<string, unknown>,
  prefix = '',
  out: Record<string, string> = {},
): Record<string, string> {
  for (const [key, value] of Object.entries(obj)) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      flattenParams(value as Record<string, unknown>, name, out);
    } else if (value !== undefined && value !== null) {
      out[name] = Array.isArray(value) ? JSON.stringify(value) : String(value);
    }
  }
  return out;
}

// Deliberately no bare 'name'/'type'/'action': SDK config and state
// dumps ({"name":"config",...}, {"type":"granted","name":"user"}) were
// being reported as analytics events.
const EVENT_NAME_KEYS = ['event_name', 'eventName', 'event_type', 'event'];
const PARAMS_KEYS = ['params', 'parameters', 'event_properties', 'properties', 'props', 'data', 'attributes'];

function eventFromJson(
  source: string,
  entry: LogcatEntry,
  json: Record<string, unknown>,
): AnalyticsEvent | null {
  const nameKey = EVENT_NAME_KEYS.find(
    (key) => typeof json[key] === 'string' && (json[key] as string).trim(),
  );
  if (!nameKey) return null;
  const name = String(json[nameKey]).trim();

  let params: Record<string, string> = {};
  const paramsKey = PARAMS_KEYS.find(
    (key) => json[key] && typeof json[key] === 'object' && !Array.isArray(json[key]),
  );
  if (paramsKey) {
    params = flattenParams(json[paramsKey] as Record<string, unknown>);
  } else {
    const rest = { ...json };
    delete rest[nameKey];
    params = flattenParams(rest);
  }

  return { source, name, params, entryId: entry.id, time: entry.time, tag: entry.tag, raw: entry.raw };
}

interface SdkSignature {
  source: string;
  tagPattern: RegExp;
}

const SDK_TAGS: SdkSignature[] = [
  { source: 'Firebase', tagPattern: /^(FA|FA-SVC|FirebaseAnalytics)$/ },
  { source: 'Amplitude', tagPattern: /amplitude/i },
  { source: 'Mixpanel', tagPattern: /mixpanel/i },
  { source: 'Segment', tagPattern: /^Segment(-Analytics)?$/i },
  { source: 'AppsFlyer', tagPattern: /appsflyer/i },
  { source: 'Adjust', tagPattern: /^Adjust$/i },
  { source: 'Braze', tagPattern: /braze|appboy/i },
  { source: 'CleverTap', tagPattern: /clevertap/i },
  { source: 'PostHog', tagPattern: /posthog/i },
  { source: 'GA4', tagPattern: /^(GAv4|GoogleAnalytics|gtag)$/i },
];

const ANALYTICS_HINT = /analytic|tracking|telemetry|event[_ ]?log|logger.*event/i;
const EVENT_PHRASE =
  /(?:log(?:ging|ged)?|track(?:ing|ed)?|send(?:ing)?|record(?:ing|ed)?|fire[ds]?|emit(?:ting)?)\s+(?:an?\s+)?event\b/i;

function parseKeyValues(text: string): Record<string, string> {
  const params: Record<string, string> = {};
  const pattern = /([\w.-]+)=("[^"]*"|'[^']*'|[^\s,;]+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    params[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
  return params;
}

/**
 * Detect an analytics event in a logcat entry. Returns null for
 * ordinary log lines. Known SDK dialects are recognized by tag;
 * anything else needs an analytics hint plus a structured payload
 * (JSON with an event name, or key=value pairs with an event name).
 */
export function extractAnalyticsEvent(entry: LogcatEntry): AnalyticsEvent | null {
  const { tag, message } = entry;

  // Firebase / GA4: "Logging event: origin=app,name=screen_view,params=Bundle[{...}]"
  const firebase = /^Logging event:\s*origin=(\w+),name=([\w-]+)(?:,params=(Bundle\[\{.*\}\]))?/.exec(message);
  if (firebase) {
    return {
      source: 'Firebase',
      name: firebase[2],
      params: firebase[3] ? parseBundleParams(firebase[3]) : {},
      entryId: entry.id,
      time: entry.time,
      tag,
      raw: entry.raw,
    };
  }

  const sdk = SDK_TAGS.find((sig) => sig.tagPattern.test(tag));
  const json = tryParseJsonObject(message);
  if (sdk && json) {
    const event = eventFromJson(sdk.source, entry, json);
    if (event) return event;
  }
  if (sdk) {
    const kv = parseKeyValues(message);
    // No bare name= fallback: SDK init/config lines carry name=<app or
    // campaign> and were detected as events named after the app.
    const name = kv.event_name ?? kv.eventName ?? kv.event;
    if (name) {
      const params = { ...kv };
      delete params.event_name;
      delete params.eventName;
      delete params.event;
      return { source: sdk.source, name, params, entryId: entry.id, time: entry.time, tag, raw: entry.raw };
    }
    // SDK tag with a quoted event name, e.g. Amplitude: track "Purchase Completed"
    const quoted = /["']([\w][\w .:/-]{1,60})["']/.exec(message);
    if (quoted && EVENT_PHRASE.test(message)) {
      return { source: sdk.source, name: quoted[1], params: {}, entryId: entry.id, time: entry.time, tag, raw: entry.raw };
    }
    return null;
  }

  // Generic: needs an analytics hint in tag or phrasing, plus structure.
  const hinted = ANALYTICS_HINT.test(tag) || ANALYTICS_HINT.test(message) || EVENT_PHRASE.test(message);
  if (!hinted) return null;

  if (json) {
    const event = eventFromJson('generic', entry, json);
    if (event) return event;
  }

  const kv = parseKeyValues(message);
  const name = kv.event_name ?? kv.eventName ?? kv.event;
  if (name && Object.keys(kv).length >= 2) {
    const params = { ...kv };
    delete params.event_name;
    delete params.eventName;
    delete params.event;
    return { source: 'generic', name, params, entryId: entry.id, time: entry.time, tag, raw: entry.raw };
  }

  // Require "event: <name>" or 'event "<name>"'. The loose form matched
  // prose like "logging event handler registered for click" and
  // reported the rest of the sentence as an event name.
  const phrase = new RegExp(
    `${EVENT_PHRASE.source}(?:\\s*:\\s*["']?|\\s+["'])([\\w][\\w .:/-]{1,60}?)["']?(?:\\s*[,({]|$)`,
    'i',
  ).exec(message);
  if (phrase && (ANALYTICS_HINT.test(tag) || ANALYTICS_HINT.test(message))) {
    return { source: 'generic', name: phrase[1].trim(), params: kv, entryId: entry.id, time: entry.time, tag, raw: entry.raw };
  }

  return null;
}

export const LOGCAT_LEVEL_ORDER: Record<LogcatLevel, number> = {
  V: 0,
  D: 1,
  I: 2,
  W: 3,
  E: 4,
  F: 5,
  S: 6,
};
