import { execFile } from 'child_process';
import { randomInt } from 'crypto';
import {
  buildPairingQrPayload,
  findConnectService,
  findPairingService,
  parseMdnsServices,
  randomToken,
  type AdbPairingStatus,
} from '../../shared/adbPairing';
import { resolveAdbPath } from '../utils/adbPath';
import { getShellEnv } from '../utils/shellEnv';

const POLL_MS = 1000;
const SESSION_MS = 120_000;
const CONNECT_WAIT_MS = 30_000;

type StatusListener = (status: AdbPairingStatus) => void;

function secureRandom(): number {
  return randomInt(0, 1_000_000) / 1_000_000;
}

function runAdb(args: string[], timeoutMs = 15_000): Promise<{ ok: boolean; output: string }> {
  const adb = resolveAdbPath() ?? 'adb';
  return new Promise((resolve) => {
    execFile(adb, args, { env: getShellEnv(), timeout: timeoutMs }, (error, stdout, stderr) => {
      const output = `${stdout ?? ''}${stderr ?? ''}`.trim();
      resolve({ ok: !error, output });
    });
  });
}

class AdbPairingService {
  private listener: StatusListener | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private serviceName = '';
  private password = '';
  private expiresAt = 0;
  private phase: 'idle' | 'waiting' | 'pairing' | 'connecting' = 'idle';
  private pairedHost: string | null = null;
  private connectDeadline = 0;
  private busy = false;

  onStatus(listener: StatusListener): void {
    this.listener = listener;
  }

  private emit(status: AdbPairingStatus): void {
    this.listener?.(status);
  }

  start(): AdbPairingStatus {
    this.stopTimer();
    this.serviceName = `mockforge-${randomToken(6, secureRandom)}`;
    this.password = randomToken(10, secureRandom);
    this.expiresAt = Date.now() + SESSION_MS;
    this.phase = 'waiting';
    this.pairedHost = null;
    const status: AdbPairingStatus = {
      state: 'waiting',
      qrPayload: buildPairingQrPayload(this.serviceName, this.password),
      expiresAt: this.expiresAt,
    };
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    return status;
  }

  stop(): { success: boolean } {
    this.stopTimer();
    this.phase = 'idle';
    return { success: true };
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private finish(status: AdbPairingStatus): void {
    this.stopTimer();
    this.phase = 'idle';
    this.emit(status);
  }

  private async tick(): Promise<void> {
    if (this.busy || this.phase === 'idle') return;
    if (this.phase === 'waiting' && Date.now() > this.expiresAt) {
      this.finish({ state: 'expired' });
      return;
    }
    if (this.phase === 'connecting' && Date.now() > this.connectDeadline) {
      this.finish({
        state: 'error',
        error: 'Paired, but the device did not appear for connection. Check wireless debugging is still on.',
      });
      return;
    }
    this.busy = true;
    try {
      const mdns = await runAdb(['mdns', 'services'], 8_000);
      const services = parseMdnsServices(mdns.output);

      if (this.phase === 'waiting') {
        const pairing = findPairingService(services, this.serviceName);
        if (!pairing) return;
        this.phase = 'pairing';
        this.emit({ state: 'pairing' });
        const result = await runAdb(
          ['pair', `${pairing.host}:${pairing.port}`, this.password],
          20_000,
        );
        if (!/successfully paired/i.test(result.output)) {
          this.finish({ state: 'error', error: result.output || 'Pairing failed' });
          return;
        }
        this.pairedHost = pairing.host;
        this.phase = 'connecting';
        this.connectDeadline = Date.now() + CONNECT_WAIT_MS;
        this.emit({ state: 'connecting' });
        return;
      }

      if (this.phase === 'connecting') {
        const connect = findConnectService(services, this.pairedHost ?? undefined);
        if (!connect) return;
        const address = `${connect.host}:${connect.port}`;
        const result = await runAdb(['connect', address], 20_000);
        if (/connected to|already connected/i.test(result.output)) {
          this.finish({ state: 'connected', deviceId: address });
        } else {
          this.finish({ state: 'error', error: result.output || 'Connection failed' });
        }
      }
    } finally {
      this.busy = false;
    }
  }

  /** Manual fallback: "Pair device with pairing code" shows host:port + 6-digit code. */
  async pairManual(hostPort: string, code: string): Promise<AdbPairingStatus> {
    const target = hostPort.trim();
    if (!/^[\w.-]+:\d+$/.test(target)) {
      return { state: 'error', error: 'Use the IP address and port shown on the phone, like 192.168.1.10:37123' };
    }
    this.stopTimer();
    this.phase = 'pairing';
    this.emit({ state: 'pairing' });
    const pairResult = await runAdb(['pair', target, code.trim()], 20_000);
    if (!/successfully paired/i.test(pairResult.output)) {
      const status: AdbPairingStatus = { state: 'error', error: pairResult.output || 'Pairing failed' };
      this.emit(status);
      this.phase = 'idle';
      return status;
    }
    this.pairedHost = target.split(':')[0];
    this.phase = 'connecting';
    this.connectDeadline = Date.now() + CONNECT_WAIT_MS;
    this.emit({ state: 'connecting' });
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    return { state: 'connecting' };
  }
}

export const adbPairingService = new AdbPairingService();
