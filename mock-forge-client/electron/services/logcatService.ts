import { execFile, spawn, type ChildProcess } from 'child_process';
import { parseLogcatLine, type LogcatEntry } from '../../shared/logcat';
import { resolveAdbPath } from '../utils/adbPath';
import { getShellEnv } from '../utils/shellEnv';

const BATCH_MS = 120;
const MAX_BATCH = 500;

type EntriesListener = (entries: LogcatEntry[]) => void;

class LogcatService {
  private proc: ChildProcess | null = null;
  private deviceId: string | null = null;
  private buffer = '';
  private pending: LogcatEntry[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private nextId = 1;
  private listener: EntriesListener | null = null;
  private consumers = 0;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private restartDelayMs = 1000;

  onEntries(listener: EntriesListener): void {
    this.listener = listener;
  }

  start(deviceId: string): { success: boolean; error?: string } {
    // Reference-counted: the logcat panel and an evidence recording can
    // both need the stream; one stopping must not kill it for the other.
    this.consumers += 1;
    if (this.proc && this.deviceId === deviceId) {
      return { success: true };
    }
    this.stopProcess();

    const adb = resolveAdbPath() ?? 'adb';
    try {
      // -T 1: only new lines, no replay of the whole device buffer.
      this.proc = spawn(adb, ['-s', deviceId, 'logcat', '-v', 'threadtime', '-T', '1'], {
        env: getShellEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      this.consumers = Math.max(0, this.consumers - 1);
      return { success: false, error: (error as Error).message };
    }
    this.deviceId = deviceId;
    this.buffer = '';

    const proc = this.proc;
    proc.stderr?.on('data', () => { /* drain: undrained stderr can block adb */ });
    proc.stdout?.setEncoding('utf8');
    proc.stdout?.on('data', (chunk: string) => this.consume(chunk));
    // Identity check: a stale exit/error from a replaced process must not
    // clear the reference to its successor. If the stream dies on its own
    // (Wi-Fi ADB hiccup, device reboot) while someone still needs it,
    // restart with backoff instead of silently going dark until the user
    // toggles the panel/recording.
    let handled = false;
    const onGone = () => {
      if (handled || this.proc !== proc) return;
      handled = true;
      const deviceId = this.deviceId;
      this.proc = null;
      this.deviceId = null;
      if (this.consumers > 0 && deviceId) {
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          if (this.consumers > 0 && !this.proc) {
            // Re-acquire without inflating the refcount.
            this.consumers -= 1;
            this.start(deviceId);
          }
        }, this.restartDelayMs);
        this.restartDelayMs = Math.min(this.restartDelayMs * 2, 5000);
      }
    };
    proc.on('exit', onGone);
    proc.on('error', onGone);
    // restartDelayMs resets in consume(), not here: resetting on every
    // start() also reset it on every auto-restart, so a device that
    // kills logcat instantly was respawned every ~1s forever.

    return { success: true };
  }

  /** Force-stop regardless of refcount (app quit): no orphan adb logcat. */
  stopAll(): { success: boolean } {
    this.consumers = 0;
    return this.stopProcess();
  }

  stop(): { success: boolean } {
    this.consumers = Math.max(0, this.consumers - 1);
    if (this.consumers > 0) {
      return { success: true };
    }
    return this.stopProcess();
  }

  private stopProcess(): { success: boolean } {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    // Deliver the last partial batch instead of dropping up to 120ms of
    // entries (analytics/errors right before a recording stops).
    this.flush();
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.pending = [];
    if (this.proc) {
      this.proc.removeAllListeners();
      this.proc.kill();
      this.proc = null;
    }
    this.deviceId = null;
    return { success: true };
  }

  private consume(chunk: string): void {
    this.restartDelayMs = 1000; // stream is alive: backoff can reset
    this.buffer += chunk;
    // A device spewing one endless line must not grow memory unbounded.
    if (this.buffer.length > 1_000_000 && !this.buffer.includes('\n')) {
      this.buffer = this.buffer.slice(-100_000);
    }
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';
    for (const line of lines) {
      const entry = parseLogcatLine(line.replace(/\r$/, ''), this.nextId);
      if (entry) {
        this.nextId += 1;
        this.pending.push(entry);
        // Flush mid-chunk too: checking only after the loop let one
        // big pipe chunk become a single multi-thousand-entry IPC
        // batch, defeating MAX_BATCH.
        if (this.pending.length >= MAX_BATCH) this.flush();
      }
    }
    if (this.pending.length > 0 && !this.flushTimer) {
      this.flushTimer = setTimeout(() => this.flush(), BATCH_MS);
    }
  }

  private flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.pending.length === 0) return;
    const entries = this.pending;
    this.pending = [];
    this.listener?.(entries);
  }
}

export const logcatService = new LogcatService();

/**
 * Quote a value for the *device* shell. `adb shell a b c` joins its
 * arguments and the phone's /bin/sh parses the result, so an unquoted
 * deep link like myapp://x?a=1&b=2 was split at the & (the app only
 * ever saw a=1) and intent://…#Intent;scheme=…;end fell apart at the
 * semicolons — quite apart from $(…) in a saved link running on the
 * device. Single quotes are the only quoting Android's sh honors
 * literally; embedded quotes use the standard '\'' dance.
 */
export function shellQuoteForAdb(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function validateDeepLinkUri(uri: string): string | null {
  const trimmed = uri.trim();
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return 'Invalid URI: expected scheme://…';
  }
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    return 'Invalid URI: spaces and control characters must be percent-encoded (e.g. %20)';
  }
  return null;
}

export function openDeepLink(
  deviceId: string,
  uri: string,
): Promise<{ success: boolean; error?: string; output?: string }> {
  const trimmed = uri.trim();
  const invalid = validateDeepLinkUri(trimmed);
  if (invalid) {
    return Promise.resolve({ success: false, error: invalid });
  }
  const adb = resolveAdbPath() ?? 'adb';
  return new Promise((resolve) => {
    execFile(
      adb,
      ['-s', deviceId, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', shellQuoteForAdb(trimmed)],
      { env: getShellEnv(), timeout: 15_000 },
      (error, stdout, stderr) => {
        const output = `${stdout ?? ''}${stderr ?? ''}`.trim();
        // Anchored: the success line echoes the URI ("Starting: Intent
        // { dat=myapp://error-page }"), so a bare /Error/ match
        // reported failure for links that opened fine.
        if (error || /(^|\n)\s*Error\b|Exception|Activity not found/.test(output)) {
          resolve({
            success: false,
            error: output || (error as Error)?.message || 'Failed to open deep link',
            output,
          });
          return;
        }
        resolve({ success: true, output });
      },
    );
  });
}
