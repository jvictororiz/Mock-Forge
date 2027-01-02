// ADB wireless pairing (Android 11+ "Pair device with QR code").
//
// The QR payload is a WIFI-style string the phone's wireless-debugging
// scanner understands: it advertises an mDNS service named
// `adb-<serviceName>-<random>` of type _adb-tls-pairing._tcp and expects
// `adb pair <host>:<port> <password>` against it. After pairing, the
// phone advertises _adb-tls-connect._tcp and `adb connect` finishes.

export interface MdnsService {
  name: string;
  type: string;
  host: string;
  port: number;
}

export type AdbPairingState =
  | 'waiting'
  | 'pairing'
  | 'connecting'
  | 'connected'
  | 'error'
  | 'expired';

export interface AdbPairingStatus {
  state: AdbPairingState;
  qrPayload?: string;
  deviceId?: string;
  error?: string;
  expiresAt?: number;
}

const SERVICE_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

export function randomToken(length: number, random: () => number = Math.random): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += SERVICE_CHARS[Math.floor(random() * SERVICE_CHARS.length)];
  }
  return out;
}

export function buildPairingQrPayload(serviceName: string, password: string): string {
  return `WIFI:T:ADB;S:${serviceName};P:${password};;`;
}

/**
 * Parse `adb mdns services` output. Lines look like:
 *   adb-XYZ123-aBcDeF	_adb-tls-pairing._tcp	192.168.1.10:37123
 * separated by tabs or spaces, under a "List of discovered mdns services"
 * header.
 */
export function parseMdnsServices(output: string): MdnsService[] {
  const services: MdnsService[] = [];
  for (const line of output.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) continue;
    const [name, type, hostPort] = parts;
    if (!type.startsWith('_adb')) continue;
    const match = hostPort.match(/^(.+):(\d+)$/);
    if (!match) continue;
    services.push({ name, type, host: match[1], port: Number(match[2]) });
  }
  return services;
}

export function findPairingService(services: MdnsService[], serviceName: string): MdnsService | null {
  return (
    services.find(
      (s) => s.type === '_adb-tls-pairing._tcp' && s.name.includes(serviceName),
    ) ?? null
  );
}

export function findConnectService(services: MdnsService[], host?: string): MdnsService | null {
  const candidates = services.filter((s) => s.type === '_adb-tls-connect._tcp');
  if (host) {
    // Strict: after pairing with one phone, falling back to any other
    // _adb-tls-connect service on the network connected to (and
    // reported success for) a different device.
    return candidates.find((s) => s.host === host) ?? null;
  }
  return candidates[0] ?? null;
}
