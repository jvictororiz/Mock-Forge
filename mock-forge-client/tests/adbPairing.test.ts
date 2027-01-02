import { describe, expect, it } from 'vitest';
import {
  buildPairingQrPayload,
  findConnectService,
  findPairingService,
  parseMdnsServices,
  randomToken,
} from '../shared/adbPairing';

describe('adb pairing QR payload', () => {
  it('builds the WIFI:T:ADB payload the phone scanner expects', () => {
    expect(buildPairingQrPayload('mockforge-AbC123', 'xYz9876543')).toBe(
      'WIFI:T:ADB;S:mockforge-AbC123;P:xYz9876543;;',
    );
  });

  it('generates tokens of the requested length', () => {
    expect(randomToken(10)).toHaveLength(10);
    expect(randomToken(6, () => 0)).toBe('aaaaaa');
  });
});

describe('parseMdnsServices', () => {
  it('parses adb mdns services output', () => {
    const output = [
      'List of discovered mdns services',
      'adb-mockforge-AbC123-xYz987\t_adb-tls-pairing._tcp\t192.168.1.10:37123',
      'adb-serial123-abc\t_adb-tls-connect._tcp\t192.168.1.10:41235',
      'some-printer\t_ipp._tcp\t192.168.1.20:631',
      '',
    ].join('\n');
    const services = parseMdnsServices(output);
    expect(services).toHaveLength(2);
    expect(findPairingService(services, 'mockforge-AbC123')).toEqual({
      name: 'adb-mockforge-AbC123-xYz987',
      type: '_adb-tls-pairing._tcp',
      host: '192.168.1.10',
      port: 37123,
    });
    expect(findConnectService(services, '192.168.1.10')?.port).toBe(41235);
  });

  it('ignores other pairing services and prefers the same host for connect', () => {
    const services = parseMdnsServices(
      [
        'adb-other-zzz _adb-tls-pairing._tcp 192.168.1.99:30000',
        'adb-a _adb-tls-connect._tcp 192.168.1.50:40000',
        'adb-b _adb-tls-connect._tcp 192.168.1.10:40001',
      ].join('\n'),
    );
    expect(findPairingService(services, 'mockforge-AbC123')).toBeNull();
    expect(findConnectService(services, '192.168.1.10')?.name).toBe('adb-b');
    expect(findConnectService(services)?.name).toBe('adb-a');
    // After pairing with one host, never fall back to another device
    // that happens to advertise _adb-tls-connect on the same network.
    expect(findConnectService(services, '192.168.1.77')).toBeNull();
  });
});
