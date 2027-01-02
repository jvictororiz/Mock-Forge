import { spawn, type ChildProcess } from 'child_process';
import { resolveAdbPath } from '../utils/adbPath';
import { getShellEnv } from '../utils/shellEnv';

let trackerProcess: ChildProcess | null = null;
let trackerWanted = false;
let trackerRestartTimer: ReturnType<typeof setTimeout> | null = null;
let trackerRestartDelayMs = 1000;

export function startAdbDeviceTracker(onChange: () => void): void {
  stopAdbDeviceTracker();
  trackerWanted = true;

  const adb = resolveAdbPath();
  if (!adb) return;

  const child = spawn(adb, ['track-devices'], {
    env: getShellEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  trackerProcess = child;

  child.stdout?.on('data', () => {
    trackerRestartDelayMs = 1000; // alive: backoff can reset
    onChange();
  });

  child.stderr?.on('data', () => {
    onChange();
  });

  // If adb track-devices dies on its own (adb server restart, Wi-Fi ADB
  // churn), restart it with backoff while polling wants it; the 1s poll
  // covers the gap but should not be the only signal forever.
  let handled = false;
  const onGone = () => {
    if (handled || trackerProcess !== child) return;
    handled = true;
    trackerProcess = null;
    if (!trackerWanted) return;
    trackerRestartTimer = setTimeout(() => {
      trackerRestartTimer = null;
      if (trackerWanted && !trackerProcess) startAdbDeviceTracker(onChange);
    }, trackerRestartDelayMs);
    trackerRestartDelayMs = Math.min(trackerRestartDelayMs * 2, 10000);
  };
  child.on('exit', onGone);
  child.on('error', onGone);
  // No reset here: auto-restart goes through startAdbDeviceTracker, so
  // resetting on start defeated the backoff (respawn every ~1s forever
  // when adb track-devices dies instantly).
}

export function stopAdbDeviceTracker(): void {
  trackerWanted = false;
  if (trackerRestartTimer) {
    clearTimeout(trackerRestartTimer);
    trackerRestartTimer = null;
  }
  const child = trackerProcess;
  trackerProcess = null;
  if (!child) return;

  try {
    child.kill('SIGTERM');
  } catch {
    // already gone
  }
}
