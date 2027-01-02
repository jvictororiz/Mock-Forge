import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, nativeImage, net, protocol, screen, shell } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'fs';
import { arch, release, tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { pathToFileURL } from 'url';
import { MockServerProcessManager } from './services/MockServerProcessManager';
import { MockServerAdapter, routeToExpectation, upsertRouteFromCapturedRequest, createFullMockRouteFromCaptured, createFullMockRoutesFromCaptured, environmentToInterceptRoutes, environmentToProxyRequestMocks } from './services/MockServerAdapter';
import { EnvironmentStorage } from './services/EnvironmentStorage';
import { checkJava, checkJar } from './services/javaCheck';
import { getLocalIpAddress } from './services/network';
import { ProxyProcessManager, getInternalPort } from './services/ProxyProcessManager';
import { executeRoute, restoreExecutionEnvironment } from './services/routeExecutor';
import { resolveRequestConsumer } from '../shared/consumerUtils';
import type { Environment, Route, CapturedRequest, MockKind } from '../shared/types';
import { logAdbReverse } from './adbReverseLog';
import { setupAdbReverse, removeAdbReverse, getAdbStatus, connectAdbDevice, setupReverseForDevice, listAdbDevices } from './services/adbReverse';
import { scrcpyMirrorService, getMirrorStatus } from './services/scrcpyMirror';
import { logcatService, openDeepLink } from './services/logcatService';
import { evidenceStorage } from './services/EvidenceStorage';
import type { EvidenceEvent, EvidenceRecord } from '../shared/evidence';
import {
  MOCKFORGE_MAX_FILE_BYTES,
  packMockforgeEvidence,
  unpackMockforgeEvidence,
} from '../shared/mockforgeFile';
import { adbPairingService } from './services/adbPairingService';
import { copyMediaFileToClipboard } from './utils/mirrorCaptureClipboard';
import { DEFAULT_PORT } from '../shared/constants';
import { applyEnvironmentMutation } from '../shared/environmentMutations';
import {
  bumpEnvironmentRevision,
  describeMutationResult,
  isStaleEnvironmentSave,
  type EnvironmentChangedPayload,
  type EnvironmentSaveResult,
  type McpMutation,
  type McpMutationSuccess,
} from '../shared/mcpBridge';
import { prepareEnvironment, resolveUpstream } from '../shared/upstreamUtils';
import { dedupeTrafficRecords, buildTrafficFingerprint, presentTrafficRecords } from '../shared/trafficDedup';
import { createInstabilityRecord, hasTrafficInstability } from '../shared/trafficInstability';
import type { InstabilityKind } from '../shared/types';
import type { InstabilityServerSnapshot } from '../shared/instabilityLogTypes';
import { instabilityLog } from './services/InstabilityLogService';
import { startAdbDeviceTracker, stopAdbDeviceTracker } from './services/adbDeviceTracker';
import { MOCKFORGE_REQUEST_ID_HEADER, MOCKFORGE_FORCED_EXECUTION_HEADER } from '../shared/mockforgeHeaders';
import { startMcpBridge, stopMcpBridge } from './services/McpBridgeServer';
import {
  canExecuteMcpServer,
  getManualConfig,
  getMockForgeDataDir,
  listDetectedClients,
  removeClient,
  setupClient,
} from './services/McpIntegrationService';
import type { McpClientId } from '../shared/mcpTypes';
import { applyAppUpdate, checkForAppUpdate } from './services/AppUpdateService';
import { GitHubFeedbackClient } from './services/GitHubFeedbackService';
import { loadGitHubFeedbackAuth, saveGitHubFeedbackAuth } from './services/githubFeedbackAuthStore';
import {
  GITHUB_FEEDBACK_CLIENT_ID,
  GITHUB_FEEDBACK_OWNER,
  GITHUB_FEEDBACK_REPO,
  interruptibleSleep,
} from '../shared/githubFeedback';
import packageJson from '../package.json';

function getTraceId(request: CapturedRequest): string | undefined {
  return request.headers[MOCKFORGE_REQUEST_ID_HEADER]
    || request.headers['X-MockForge-Request-Id'];
}

let mainWindow: BrowserWindow | null = null;
const processManager = new MockServerProcessManager();
const tcpProxy = new ProxyProcessManager();
tcpProxy.setOnTrafficRecorded(() => {
  const latest = tcpProxy.getPassthroughTraffic().at(-1);
  if (latest && hasTrafficInstability(latest)) {
    void buildInstabilitySnapshot().then((snapshot) => {
      instabilityLog.appendFromTrafficRecord(latest, snapshot);
    });
  }
  void publishTrafficUpdate();
});
tcpProxy.setOnInstabilityLog((entry) => {
  instabilityLog.append(
    (entry.category as 'adb' | 'proxy' | 'request' | 'system') || 'proxy',
    entry.kind || 'connection_failed',
    entry.message || 'Proxy instability',
    {
      correlationId: entry.correlationId,
      details: entry.details,
    },
  );
});
const envStorage = new EnvironmentStorage();
let currentEnvironment: Environment | null = null;
let environmentWriteQueue: Promise<void> = Promise.resolve();

function enqueueEnvironmentWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = environmentWriteQueue.then(task, task);
  environmentWriteQueue = run.then(() => undefined, () => undefined);
  return run;
}
let trafficPollInterval: ReturnType<typeof setInterval> | null = null;
const TRAFFIC_POLL_ACTIVE_MS = 800;
const TRAFFIC_POLL_IDLE_MS = 2000;
let lastPublishedTrafficFingerprint = '';
let trafficPollIntervalMs = TRAFFIC_POLL_ACTIVE_MS;
let adbPollInterval: ReturnType<typeof setInterval> | null = null;
const ADB_POLL_MS = 1000;
const ADB_PROACTIVE_REFRESH_POLLS = 60;
let adbPollCount = 0;
let adbReverseActive = false;
const instabilityEvents: CapturedRequest[] = [];
const MAX_INSTABILITY_EVENTS = 50;
let adbReversedDevices: string[] = [];
let activeAdbDevice: string | null = null;
let ensureAdbReverseInFlight = false;
let adbNoDevicePolls = 0;
const lastInstabilityEventAt = new Map<string, number>();
const INSTABILITY_EVENT_COOLDOWN_MS = 10_000;
/** Consecutive empty polls before declaring the device gone (~3s grace
 * for Wi-Fi ADB hiccups where the device briefly vanishes from adb). */
const ADB_NO_DEVICE_GRACE_POLLS = 3;

scrcpyMirrorService.onChunk((chunk) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('mirror:chunk', chunk);
  }
});

adbPairingService.onStatus((status) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('adb:pair-status', status);
  }
  if (status.state === 'connected') {
    notifyServerStatusChanged();
  }
});

logcatService.onEntries((entries) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('logcat:entries', entries);
  }
});

scrcpyMirrorService.onStatus((status) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('mirror:state', status);
  }
});

function notifyServerStatusChanged(): void {
  if (mainWindow) {
    mainWindow.webContents.send('server:status-changed');
  }
}

async function buildServerStatus() {
  const javaCheck = checkJava();
  const port = getPublicPort();
  const adb = getAdbStatus(port);
  const connectedDevices = adb.devices.filter((d) => d.state === 'device');
  const activeDevice = activeAdbDevice && connectedDevices.some((d) => d.id === activeAdbDevice)
    ? activeAdbDevice
    : connectedDevices.find((d) => d.reverseActive)?.id ?? connectedDevices[0]?.id ?? null;

  return {
    running: isServerRunning(),
    port,
    healthy: isServerRunning() && await processManager.isHealthy(),
    javaAvailable: javaCheck.available,
    javaVersion: javaCheck.version,
    javaSource: javaCheck.source,
    jarAvailable: checkJar(),
    localIp: getLocalIpAddress(),
    lastError: processManager.getLastError(),
    proxyRequestCount: tcpProxy.isRunning() ? tcpProxy.getRequestCount() : 0,
    adbAvailable: adb.available,
    adbDevices: adb.devices,
    adbReverseActive,
    activeAdbDevice: activeDevice,
    deviceBaseUrl: adbReverseActive ? `http://localhost:${port}` : null,
  };
}

async function buildInstabilitySnapshot(): Promise<InstabilityServerSnapshot> {
  const status = await buildServerStatus();
  return {
    running: status.running,
    port: status.port,
    healthy: status.healthy,
    proxyRequestCount: status.proxyRequestCount,
    proxyActiveConnections: tcpProxy.getActiveConnections(),
    adbReverseActive: status.adbReverseActive,
    adbDevices: status.adbDevices.map((device) => ({
      id: device.id,
      state: device.state,
      reverseActive: device.reverseActive,
    })),
    activeAdbDevice: status.activeAdbDevice,
    deviceBaseUrl: status.deviceBaseUrl,
    lastError: status.lastError,
  };
}

function syncAdbStatusToProxy(): void {
  void tcpProxy.setAdbStatus(adbReverseActive);
}

function recordInstabilityEvent(
  kind: InstabilityKind,
  message: string,
  details?: Record<string, unknown>,
): void {
  // The ADB watchdog polls every second; without a cooldown a persistent
  // condition floods the traffic list with one event per poll.
  const now = Date.now();
  const last = lastInstabilityEventAt.get(kind) ?? 0;
  if (now - last < INSTABILITY_EVENT_COOLDOWN_MS) return;
  lastInstabilityEventAt.set(kind, now);
  const record = createInstabilityRecord(kind, message, details);
  instabilityEvents.unshift(record);
  if (instabilityEvents.length > MAX_INSTABILITY_EVENTS) {
    instabilityEvents.length = MAX_INSTABILITY_EVENTS;
  }
  void buildInstabilitySnapshot().then((snapshot) => {
    instabilityLog.append('adb', kind, message, {
      correlationId: record.id,
      details: { ...details, serverSnapshot: snapshot },
    });
    instabilityLog.appendFromTrafficRecord(record, snapshot);
  });
  void publishTrafficUpdate();
}

async function ensureAdbReverse(forceRefresh = false): Promise<void> {
  if (!isServerRunning() || ensureAdbReverseInFlight) return;
  ensureAdbReverseInFlight = true;
  try {
    await ensureAdbReverseInner(forceRefresh);
  } finally {
    ensureAdbReverseInFlight = false;
  }
}

async function ensureAdbReverseInner(forceRefresh = false): Promise<void> {

  adbPollCount += 1;
  const shouldProactivelyRefresh = adbPollCount % ADB_PROACTIVE_REFRESH_POLLS === 0;

  const port = getPublicPort();
  const adb = getAdbStatus(port);
  if (!adb.available) return;

  const connectedIds = adb.devices.filter((d) => d.state === 'device').map((d) => d.id);
  const targets = [...new Set([
    ...(activeAdbDevice ? [activeAdbDevice] : []),
    ...adbReversedDevices,
    ...connectedIds,
  ])].filter((id) => connectedIds.includes(id));

  if (targets.length === 0) {
    adbNoDevicePolls += 1;
    if ((adbReverseActive || activeAdbDevice) && adbNoDevicePolls >= ADB_NO_DEVICE_GRACE_POLLS) {
      logAdbReverse('no_devices_connected', {
        port,
        wasActive: adbReverseActive,
        previousDevices: adbReversedDevices,
        hint: 'in_flight_requests_may_fail_or_disconnect_until_a_device_reconnects',
      });
      recordInstabilityEvent(
        'adb_no_device',
        'No Android device connected — ADB reverse tunnel is inactive',
        { port, previousDevices: adbReversedDevices },
      );
      adbReverseActive = false;
      activeAdbDevice = null;
      notifyServerStatusChanged();
    }
    return;
  }
  adbNoDevicePolls = 0;

  // Reuse the listing we already paid for instead of re-running
  // `adb devices` + getprops + `reverse --list` per target, synchronously,
  // on every 1s poll.
  const reverseById = new Map(adb.devices.map((d) => [d.id, d.reverseActive]));
  const missingReverse = targets.filter((id) => !reverseById.get(id));
  const allReversed = missingReverse.length === 0;

  if (adbReverseActive && allReversed && !forceRefresh && !shouldProactivelyRefresh) return;

  const hadActiveReverse = adbReverseActive;

  if (hadActiveReverse && missingReverse.length > 0) {
    logAdbReverse('reverse_lost', {
      port,
      missingDevices: missingReverse,
      activeDevices: targets.filter((id) => !missingReverse.includes(id)),
      previouslyReversed: adbReversedDevices,
      hint: 'adb_tunnel_dropped_requests_to_localhost_may_fail_until_restore',
    });
    recordInstabilityEvent(
      'adb_reverse_lost',
      'ADB reverse tunnel lost — mobile requests to localhost may fail until restored',
      { port, missingDevices: missingReverse },
    );
  }

  const result = await setupAdbReverse(port, targets);
  const wasActive = adbReverseActive;
  adbReverseActive = result.success;
  adbReversedDevices = result.devices;

  if (result.success && !activeAdbDevice && result.devices.length > 0) {
    activeAdbDevice = result.devices[0];
  }

  if (!result.success && (hadActiveReverse || missingReverse.length > 0)) {
    logAdbReverse('reverse_restore_failed', {
      port,
      targetDevices: targets,
      missingDevices: missingReverse,
      hadActiveReverse,
      error: result.error,
      hint: 'check_usb_wifi_adb_connection_and_reconnect_device',
    });
    recordInstabilityEvent(
      'adb_reverse_restore_failed',
      'Failed to restore ADB reverse tunnel',
      { port, error: result.error, missingDevices: missingReverse },
    );
  }

  if (result.success && hadActiveReverse && missingReverse.length > 0) {
    instabilityLog.append(
      'adb',
      'adb_reverse_restored',
      'ADB reverse tunnel restored',
      { details: { port, devices: result.devices } },
    );
  }

  if (result.success || wasActive !== adbReverseActive) {
    syncAdbStatusToProxy();
    notifyServerStatusChanged();
  }
}

function startAdbPolling(): void {
  stopAdbPolling();
  adbPollCount = 0;
  void ensureAdbReverse(true);
  adbPollInterval = setInterval(() => {
    void ensureAdbReverse();
  }, ADB_POLL_MS);
  startAdbDeviceTracker(() => {
    void ensureAdbReverse(true);
  });
}

function stopAdbPolling(): void {
  stopAdbDeviceTracker();
  if (adbPollInterval) {
    clearInterval(adbPollInterval);
    adbPollInterval = null;
  }
}

async function getAllTrafficRecords(): Promise<CapturedRequest[]> {
  if (!isServerRunning()) return [...instabilityEvents];
  const mockServerTraffic = enrichTraffic(await getAdapter().getRecordedRequests());
  const passthroughTraffic = enrichTraffic(tcpProxy.getPassthroughTraffic());
  return presentTrafficRecords(dedupeTrafficRecords([
    ...instabilityEvents,
    ...passthroughTraffic,
    ...mockServerTraffic,
  ])).sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
}

function getPublicPort(): number {
  return currentEnvironment?.port ?? DEFAULT_PORT;
}

function reloadCurrentEnvironment(): Environment | null {
  if (!currentEnvironment) {
    currentEnvironment = envStorage.getDefaultEnvironment();
    return currentEnvironment;
  }
  const fresh = envStorage.get(currentEnvironment.id);
  currentEnvironment = fresh ? prepareEnvironment(fresh) : envStorage.getDefaultEnvironment();
  return currentEnvironment;
}

function applyEnvironment(env: Environment): Environment {
  const prepared = prepareEnvironment(env);
  currentEnvironment = prepared;
  envStorage.setCurrentId(prepared.id);
  return prepared;
}

function getAdapter(): MockServerAdapter {
  return new MockServerAdapter(`http://127.0.0.1:${getInternalPort(getPublicPort())}`);
}

function isServerRunning(): boolean {
  return processManager.isRunning() && tcpProxy.isRunning();
}

function resolveAppIconPath(): string {
  const candidates = [
    join(__dirname, '../resources/icon.png'),
    join(app.getAppPath(), 'resources/icon.png'),
    join(process.resourcesPath, 'icon.png'),
  ];
  return candidates.find((path) => existsSync(path)) ?? candidates[0];
}

function getAppIcon() {
  return nativeImage.createFromPath(resolveAppIconPath());
}

function applyAppIcon(): void {
  const icon = getAppIcon();
  if (process.platform === 'darwin' && app.dock) {
    app.dock.setIcon(icon);
  }
}

function setupApplicationMenu(): void {
  const isMac = process.platform === 'darwin';
  // Free Cmd/Ctrl+R for Monaco find/replace; reload stays on Shift+R.
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [{
          label: app.name,
          submenu: [
            { role: 'about' as const },
            { type: 'separator' as const },
            { role: 'services' as const },
            { type: 'separator' as const },
            { role: 'hide' as const },
            { role: 'hideOthers' as const },
            { role: 'unhide' as const },
            { type: 'separator' as const },
            { role: 'quit' as const },
          ],
        }]
      : []),
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(isMac
          ? [
              { role: 'pasteAndMatchStyle' as const },
              { role: 'delete' as const },
              { role: 'selectAll' as const },
            ]
          : [
              { role: 'delete' as const },
              { type: 'separator' as const },
              { role: 'selectAll' as const },
            ]),
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload', accelerator: 'CmdOrCtrl+Shift+R' },
        { role: 'forceReload', accelerator: 'CmdOrCtrl+Shift+Alt+R' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac
          ? [
              { type: 'separator' as const },
              { role: 'front' as const },
            ]
          : [{ role: 'close' as const }]),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(): void {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const isMac = process.platform === 'darwin';

  mainWindow = new BrowserWindow({
    width,
    height,
    minWidth: 1100,
    minHeight: 600,
    icon: getAppIcon(),
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 16, y: 18 },
        }
      : {
          autoHideMenuBar: true,
        }),
    backgroundColor: '#1a1a1f',
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(join(__dirname, '../dist/index.html'));
  }

  mainWindow.maximize();

  mainWindow.webContents.once('did-finish-load', () => {
    rendererReady = true;
    flushPendingEvidenceImports();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    rendererReady = false;
  });
}

function enrichTraffic(requests: Awaited<ReturnType<MockServerAdapter['getRecordedRequests']>>) {
  return requests.map((req) => {
    const traceId = req.headers['x-mockforge-request-id']
      || req.headers['X-MockForge-Request-Id'];
    const headers = req.forcedExecution
      ? { ...req.headers, [MOCKFORGE_FORCED_EXECUTION_HEADER]: '1' }
      : req.headers;
    const consumer = resolveRequestConsumer(headers, req.clientIp, req.userAgent);
    return {
      ...req,
      durationMs: req.durationMs ?? (traceId ? tcpProxy.getTiming(traceId) : undefined),
      clientIp: consumer.clientIp,
      userAgent: consumer.userAgent,
      consumerId: consumer.consumerId,
      consumerLabel: consumer.label,
      consumerPlatform: consumer.platform,
    };
  });
}

async function publishTrafficUpdate(): Promise<void> {
  if (!isServerRunning() || !mainWindow) return;
  try {
    const mockServerTraffic = enrichTraffic(await getAdapter().getRecordedRequests());
    const passthroughTraffic = enrichTraffic(tcpProxy.getPassthroughTraffic());
    const allDeduped = dedupeTrafficRecords([
      ...instabilityEvents,
      ...passthroughTraffic,
      ...mockServerTraffic,
    ])
      .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
    const merged = presentTrafficRecords(allDeduped).slice(0, 50);

    const fingerprint = buildTrafficFingerprint(merged);
    if (fingerprint === lastPublishedTrafficFingerprint) {
      if (trafficPollIntervalMs === TRAFFIC_POLL_ACTIVE_MS) {
        rescheduleTrafficPolling(TRAFFIC_POLL_IDLE_MS);
      }
      return;
    }

    lastPublishedTrafficFingerprint = fingerprint;
    if (trafficPollIntervalMs !== TRAFFIC_POLL_ACTIVE_MS) {
      rescheduleTrafficPolling(TRAFFIC_POLL_ACTIVE_MS);
    }
    mainWindow.webContents.send('traffic:update', merged);
  } catch {
    // server may be stopping
  }
}

function rescheduleTrafficPolling(intervalMs: number): void {
  if (trafficPollIntervalMs === intervalMs && trafficPollInterval) return;
  trafficPollIntervalMs = intervalMs;
  stopTrafficPolling();
  trafficPollInterval = setInterval(() => {
    void publishTrafficUpdate();
  }, trafficPollIntervalMs);
}

function startTrafficPolling(): void {
  lastPublishedTrafficFingerprint = '';
  trafficPollIntervalMs = TRAFFIC_POLL_ACTIVE_MS;
  stopTrafficPolling();
  void publishTrafficUpdate();
  trafficPollInterval = setInterval(() => {
    void publishTrafficUpdate();
  }, trafficPollIntervalMs);
}

function stopTrafficPolling(): void {
  if (trafficPollInterval) {
    clearInterval(trafficPollInterval);
    trafficPollInterval = null;
  }
}

// --- .mockforge file association (open via OS) ---
//
// Double-clicking a .mockforge file imports it into the evidence
// library. macOS delivers it through 'open-file'; Windows/Linux pass it
// as argv, which needs a single-instance lock so a second launch hands
// the path to the running app instead of starting a rival instance
// (two instances would fight over the MockServer/proxy ports anyway).

let rendererReady = false;
const pendingEvidenceImports: string[] = [];

type EvidenceImportResult = {
  success: boolean;
  canceled?: boolean;
  record?: EvidenceRecord;
  name?: string;
  error?: string;
};

/** Validate + unpack a .mockforge file into the library under a new id. */
function importEvidenceFile(filePath: string): EvidenceImportResult {
  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) return { success: false, error: 'Not a file' };
    if (stat.size > MOCKFORGE_MAX_FILE_BYTES) {
      return { success: false, error: 'File is too large to be a MockForge evidence' };
    }
    const unpacked = unpackMockforgeEvidence(readFileSync(filePath));
    // The entry name (magic-verified in unpack) is the truth about the
    // container; meta.mimeType inside the file is untrusted and may
    // claim mp4 for a WebM payload or vice versa.
    unpacked.record.meta = {
      ...unpacked.record.meta,
      mimeType: unpacked.videoEntry.endsWith('.mp4') ? 'video/mp4' : 'video/webm',
    };
    const record = evidenceStorage.importRecord(unpacked.record, Buffer.from(unpacked.video));
    return { success: true, record, name: record.meta.name };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Import failed' };
  }
}

function flushPendingEvidenceImports(): void {
  if (!rendererReady || !mainWindow || mainWindow.isDestroyed()) return;
  while (pendingEvidenceImports.length > 0) {
    const filePath = pendingEvidenceImports.shift()!;
    const result = importEvidenceFile(filePath);
    mainWindow.webContents.send('evidences:imported', {
      success: result.success,
      name: result.name,
      error: result.error,
    });
  }
}

function focusMainWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  } else if (app.isReady()) {
    createWindow();
  }
}

function queueEvidenceImports(filePaths: string[], workingDirectory?: string): void {
  const mockforgeFiles = filePaths.filter(
    (filePath) => typeof filePath === 'string' && filePath.toLowerCase().endsWith('.mockforge'),
  );
  if (mockforgeFiles.length === 0) return;
  // Relative paths resolve against the launching process's cwd, which
  // for second-instance is NOT this process's cwd.
  pendingEvidenceImports.push(
    ...mockforgeFiles.map((filePath) => resolve(workingDirectory ?? process.cwd(), filePath)),
  );
  // macOS: window closed but app alive — reopen so the import is
  // visible instead of sitting in the queue until a manual reopen.
  focusMainWindow();
  flushPendingEvidenceImports();
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv, workingDirectory) => {
    // Relaunching the app with no file used to do nothing visible:
    // queueEvidenceImports returns early and the existing window
    // stayed minimized/behind other windows.
    focusMainWindow();
    queueEvidenceImports(argv.slice(1), workingDirectory);
  });
  // Cold start with a file argument (Windows/Linux file association).
  queueEvidenceImports(process.argv.slice(app.isPackaged ? 1 : 2));
}

app.on('open-file', (event, filePath) => {
  event.preventDefault();
  if (gotSingleInstanceLock) queueEvidenceImports([filePath]);
});

protocol.registerSchemesAsPrivileged([
  { scheme: 'mockforge-evidence', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

app.whenReady().then(() => {
  // app.quit() above is asynchronous; without this guard the losing
  // second instance still creates a window and starts services that
  // fight the running instance over ports.
  if (!gotSingleInstanceLock) return;
  protocol.handle('mockforge-evidence', (request) => {
    try {
      const id = new URL(request.url).hostname;
      const videoPath = evidenceStorage.videoPath(id);
      if (!videoPath) return new Response('Not found', { status: 404 });
      return net.fetch(pathToFileURL(videoPath).toString());
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
  applyAppIcon();
  setupApplicationMenu();
  instabilityLog.setLogDirectory(app.getPath('logs'));
  currentEnvironment = envStorage.getDefaultEnvironment();

  processManager.setOnUnexpectedExit(async (code, stderr) => {
    stopTrafficPolling();
    stopAdbPolling();
    await removeAdbReverse(getPublicPort());
    adbReverseActive = false;
    adbReversedDevices = [];
    activeAdbDevice = null;
    await tcpProxy.stop();
    if (mainWindow) {
      mainWindow.webContents.send('server:stopped', {
        error: `MockServer stopped unexpectedly (code ${code})${stderr ? `: ${stderr.slice(-200)}` : ''}`,
      });
    }
  });

  createWindow();
  void startMcpBridge(getMockForgeDataDir(), (mutation) => enqueueEnvironmentWrite(() => applyMcpMutation(mutation)))
    .catch((error) => {
      console.error('Failed to start MCP bridge', error);
    });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

async function cleanupForQuit(finalQuit: boolean): Promise<void> {
  // On macOS window-all-closed is not quit: the MCP bridge must stay
  // up (or MCP writes go to disk under the still-running app) and a
  // pairing in progress must not be cancelled by closing the window.
  if (finalQuit) {
    stopMcpBridge();
    adbPairingService.stop();
  }
  void githubFeedback.cancelSignIn();
  stopTrafficPolling();
  stopAdbPolling();
  logcatService.stopAll();
  await scrcpyMirrorService.stop();
  await removeAdbReverse(getPublicPort());
  await tcpProxy.stop();
  await processManager.stop();
}

app.on('window-all-closed', async () => {
  await cleanupForQuit(process.platform !== 'darwin');
  if (process.platform !== 'darwin') {
    quitCleanupDone = true; // already cleaned: don't redo it in before-quit
    app.quit();
  }
});

// Electron does not wait for an async before-quit handler: Cmd+Q /
// menu Quit used to exit the process while the awaits below were
// still pending, orphaning the Java MockServer, the proxy, and the
// adb shell behind the mirror (holding their ports for the next
// launch). Hold the quit until cleanup finishes, bounded so a hung
// child can never make the app unquittable.
let quitCleanupDone = false;
let quitCleanupInFlight = false;
app.on('before-quit', (event) => {
  if (quitCleanupDone) return;
  event.preventDefault();
  if (quitCleanupInFlight) return;
  quitCleanupInFlight = true;
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, 10_000));
  void Promise.race([cleanupForQuit(true), timeout])
    .catch((error) => console.error('Cleanup on quit failed', error))
    .finally(() => {
      quitCleanupDone = true;
      app.quit();
    });
});

// --- IPC Handlers ---

ipcMain.handle('server:status', async () => buildServerStatus());

ipcMain.handle('adb:setup', async () => {
  if (!isServerRunning()) {
    return { success: false, error: 'Server is not running' };
  }
  const result = await setupAdbReverse(getPublicPort(), adbReversedDevices.length ? adbReversedDevices : undefined);
  adbReverseActive = result.success;
  adbReversedDevices = result.devices;
  if (result.success && result.devices[0]) {
    activeAdbDevice = result.devices[0];
  }
  notifyServerStatusChanged();
  return result;
});

ipcMain.handle('adb:list', async () => {
  return listAdbDevices(isServerRunning() ? getPublicPort() : undefined);
});

ipcMain.handle('adb:connect', async (_e, address: string) => {
  const result = await connectAdbDevice(address);
  notifyServerStatusChanged();
  return result;
});

ipcMain.handle('adb:connect-device', async (_e, deviceId: string) => {
  const port = getPublicPort();
  let devices = listAdbDevices(port);
  let target = devices.find((d) => d.id === deviceId);

  if (!target || target.state !== 'device') {
    const address = deviceId.includes(':') ? deviceId : `${deviceId}:5555`;
    const connectResult = await connectAdbDevice(address);
    if (!connectResult.success) return connectResult;
    await new Promise((r) => setTimeout(r, 600));
    devices = listAdbDevices(port);
    target = devices.find((d) => d.id === deviceId || d.id === address)
      ?? devices.find((d) => d.state === 'device' && d.id.includes(deviceId.split(':')[0]));
  }

  if (!target || target.state !== 'device') {
    return { success: false, error: `Device not ready: ${deviceId}` };
  }

  if (isServerRunning()) {
    const reverseResult = await setupReverseForDevice(port, target.id);
    if (!reverseResult.success) return reverseResult;
    if (!adbReversedDevices.includes(target.id)) {
      adbReversedDevices.push(target.id);
    }
    adbReverseActive = true;
  }

  activeAdbDevice = target.id;
  notifyServerStatusChanged();
  return { success: true, deviceId: target.id };
});

ipcMain.handle('mirror:status', async () => getMirrorStatus());

ipcMain.handle('mirror:start', async (_e, deviceId?: string) => {
  const devices = listAdbDevices(isServerRunning() ? getPublicPort() : undefined)
    .filter((device) => device.state === 'device');
  const target = deviceId
    ?? activeAdbDevice
    ?? devices.find((device) => device.reverseActive)?.id
    ?? devices[0]?.id;

  if (!target) {
    return { success: false, error: 'no device connected' };
  }

  return scrcpyMirrorService.start(target);
});

ipcMain.handle('mirror:stop', async () => {
  await scrcpyMirrorService.stop();
  return { success: true };
});

ipcMain.handle('mirror:inject-touch', async (_e, input) => {
  return scrcpyMirrorService.injectTouch(input);
});

ipcMain.handle('mirror:inject-scroll', async (_e, input) => {
  return scrcpyMirrorService.injectScroll(input);
});

ipcMain.handle('mirror:inject-text', async (_e, text: string) => {
  return scrcpyMirrorService.injectText(text);
});

ipcMain.handle('mirror:inject-key', async (_e, input) => {
  return scrcpyMirrorService.injectKey(input);
});

ipcMain.handle('logcat:start', async (_e, deviceId: string) => {
  return logcatService.start(deviceId);
});

ipcMain.handle('logcat:stop', async () => {
  return logcatService.stop();
});

ipcMain.handle('adb:open-deep-link', async (_e, deviceId: string, uri: string) => {
  return openDeepLink(deviceId, uri);
});

ipcMain.handle('adb:pair-start', async () => adbPairingService.start());

ipcMain.handle('adb:pair-stop', async () => adbPairingService.stop());

ipcMain.handle('adb:pair-manual', async (_e, hostPort: string, code: string) => {
  return adbPairingService.pairManual(hostPort, code);
});

function ensureParentDirectory(filePath: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
}

ipcMain.handle('mirror:copy-screenshot', async (_e, pngBase64: string) => {
  try {
    await clipboard.write([
      new ClipboardItem({ 'image/png': new Blob([Buffer.from(pngBase64, 'base64')]) }),
    ]);
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to copy screenshot',
    };
  }
});

ipcMain.handle('mirror:save-screenshot', async (_e, pngBase64: string, defaultName?: string) => {
  const fileName = defaultName ?? `screenshot-${Date.now()}.png`;
  const result = await dialog.showSaveDialog(mainWindow!, {
    title: 'Save screenshot',
    defaultPath: join(app.getPath('pictures'), 'MockForge', fileName),
    filters: [{ name: 'PNG', extensions: ['png'] }],
  });
  if (result.canceled || !result.filePath) {
    return { success: false, canceled: true };
  }

  try {
    ensureParentDirectory(result.filePath);
    writeFileSync(result.filePath, Buffer.from(pngBase64, 'base64'));
    return { success: true, path: result.filePath };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to save screenshot',
    };
  }
});

ipcMain.handle('mirror:save-recording', async (_e, data: ArrayBuffer, mimeType: string, defaultName?: string) => {
  const extension = mimeType.includes('mp4') ? 'mp4' : 'webm';
  const fileName = defaultName ?? `recording-${Date.now()}.${extension}`;
  const result = await dialog.showSaveDialog(mainWindow!, {
    title: 'Save recording',
    defaultPath: join(app.getPath('videos'), 'MockForge', fileName),
    filters: [
      { name: 'WebM', extensions: ['webm'] },
      { name: 'MP4', extensions: ['mp4'] },
    ],
  });
  if (result.canceled || !result.filePath) {
    return { success: false, canceled: true };
  }

  try {
    ensureParentDirectory(result.filePath);
    writeFileSync(result.filePath, Buffer.from(data));
    return { success: true, path: result.filePath };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to save recording',
    };
  }
});


ipcMain.handle('evidences:list', () => evidenceStorage.list());
ipcMain.handle('evidences:get', (_e, id: string) => evidenceStorage.get(id));
ipcMain.handle('evidences:save', (_e, input: {
  name: string;
  durationMs: number;
  deviceId: string | null;
  mimeType: string;
  events: EvidenceEvent[];
  video: ArrayBuffer;
}) => evidenceStorage.save({ ...input, video: Buffer.from(input.video) }));
ipcMain.handle('evidences:delete', (_e, id: string) => evidenceStorage.delete(id));
ipcMain.handle('evidences:export', async (_e, id: string, format: 'video' | 'mockforge') => {
  const record = evidenceStorage.get(id);
  const videoPath = evidenceStorage.videoPath(id);
  if (!record || !videoPath) return { success: false, error: 'Evidence not found' };
  // 'video' shares anywhere (plain .webm/.mp4, no sidecar); 'mockforge'
  // is the single-file bundle (video + timeline) only MockForge opens.
  // The internal library sidecar in ~/.mockforge/evidences is untouched.
  const asMockforge = format === 'mockforge';
  const extension = asMockforge
    ? 'mockforge'
    : record.meta.mimeType.includes('mp4') ? 'mp4' : 'webm';
  const result = await dialog.showSaveDialog(mainWindow!, {
    title: asMockforge ? 'Save .mockforge evidence' : 'Export evidence video',
    defaultPath: join(app.getPath('videos'), 'MockForge', `${record.meta.name}.${extension}`),
    filters: [asMockforge
      ? { name: 'MockForge evidence', extensions: ['mockforge'] }
      : { name: extension.toUpperCase(), extensions: [extension] }],
  });
  if (result.canceled || !result.filePath) return { success: false, canceled: true };
  // Some save dialogs (Linux) do not append the filter extension; a
  // .mockforge file without its extension loses the OS association
  // and is hidden by the import dialog's filter.
  const targetPath = result.filePath.toLowerCase().endsWith(`.${extension}`)
    ? result.filePath
    : `${result.filePath}.${extension}`;
  if (evidenceStorage.containsPath(targetPath)) {
    return { success: false, error: 'Choose a folder outside the MockForge evidence library' };
  }
  try {
    ensureParentDirectory(targetPath);
    if (asMockforge) {
      const video = evidenceStorage.readVideo(id);
      if (!video) return { success: false, error: 'Evidence not found' };
      writeFileSync(targetPath, packMockforgeEvidence(record, video, { appVersion: packageJson.version }));
    } else {
      copyFileSync(videoPath, targetPath);
    }
    return { success: true, path: targetPath };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Export failed' };
  }
});
ipcMain.handle('evidences:import', async () => {
  const result = await dialog.showOpenDialog(mainWindow!, {
    title: 'Import .mockforge evidence',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'MockForge evidence', extensions: ['mockforge'] }],
  });
  if (result.canceled || result.filePaths.length === 0) return { success: false, canceled: true };
  let first: EvidenceImportResult | null = null;
  const errors: string[] = [];
  for (const filePath of result.filePaths) {
    const imported = importEvidenceFile(filePath);
    if (imported.success && !first) first = imported;
    if (!imported.success && imported.error) errors.push(imported.error);
  }
  if (first) {
    return errors.length > 0
      ? { ...first, error: errors.join('; ') }
      : first;
  }
  return { success: false, error: errors.join('; ') || 'Import failed' };
});
ipcMain.handle('evidences:copy-video', async (_e, id: string) => {
  const record = evidenceStorage.get(id);
  const videoPath = evidenceStorage.videoPath(id);
  if (!record || !videoPath) return { success: false, error: 'Evidence not found' };
  try {
    await copyMediaFileToClipboard(videoPath, record.meta.mimeType);
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Failed to copy video' };
  }
});

ipcMain.handle('mirror:copy-recording', async (_e, data: ArrayBuffer, mimeType: string, defaultName?: string) => {
  const extension = mimeType.includes('mp4') ? 'mp4' : 'webm';
  const fileName = defaultName ?? `recording-${Date.now()}.${extension}`;

  try {
    const tempDir = mkdtempSync(join(tmpdir(), 'mockforge-recording-'));
    const tempPath = join(tempDir, fileName);
    writeFileSync(tempPath, Buffer.from(data));
    await copyMediaFileToClipboard(tempPath, mimeType);
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to copy recording',
    };
  }
});

async function syncProxyRouting(env: Environment): Promise<void> {
  const upstream = resolveUpstream(env);
  await tcpProxy.setUpstream(upstream);
  await tcpProxy.setInterceptRoutes(environmentToInterceptRoutes(env));
  await tcpProxy.setRequestMockRoutes(environmentToProxyRequestMocks(env));
}

ipcMain.handle('server:start', () => startMockServer());

async function startMockServer(): Promise<{ success: boolean; error?: string }> {
  const env = reloadCurrentEnvironment();
  const upstream = env ? resolveUpstream(env) : undefined;
  const publicPort = getPublicPort();
  const internalPort = getInternalPort(publicPort);

  const msResult = await processManager.start(internalPort);
  if (!msResult.success) return msResult;

  const proxyResult = await tcpProxy.start(publicPort, internalPort, upstream);
  if (!proxyResult.success) {
    await processManager.stop();
    return proxyResult;
  }

  if (env) {
    const syncedEnv = { ...env, upstream };
    await syncProxyRouting(syncedEnv);
    try {
      await getAdapter().syncEnvironment(syncedEnv, { clearLog: true });
    } catch (err) {
      await processManager.stop();
      await tcpProxy.stop();
      return { success: false, error: (err as Error).message };
    }
    await syncProxyRouting(syncedEnv);
    await ensureAdbReverse();
    syncAdbStatusToProxy();
    startTrafficPolling();
    startAdbPolling();
  }
  return { success: true };
}

ipcMain.handle('server:stop', () => stopMockServer());

async function stopMockServer(): Promise<{ success: boolean }> {
  const publicPort = getPublicPort();
  if (tcpProxy.getActiveConnections() > 0) {
    recordInstabilityEvent(
      'proxy_shutdown',
      'Proxy stopped while requests were still in progress',
      { activeConnections: tcpProxy.getActiveConnections(), port: publicPort },
    );
  }
  stopTrafficPolling();
  stopAdbPolling();
  await scrcpyMirrorService.stop();
  await removeAdbReverse(publicPort);
  adbReverseActive = false;
  await tcpProxy.stop();
  await processManager.stop();
  MockServerAdapter.resetSyncState();
  return { success: true };
}

ipcMain.handle('traffic:get', async () => {
  if (!isServerRunning()) return [];
  const mockServerTraffic = enrichTraffic(await getAdapter().getRecordedRequests());
  const passthroughTraffic = enrichTraffic(tcpProxy.getPassthroughTraffic());
  return presentTrafficRecords(dedupeTrafficRecords([
    ...instabilityEvents,
    ...passthroughTraffic,
    ...mockServerTraffic,
  ]))
    .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''))
    .slice(0, 50);
});

ipcMain.handle('traffic:clear', async () => {
  if (isServerRunning()) {
    await getAdapter().clearRequestLog();
    tcpProxy.clearPassthroughTraffic();
    instabilityEvents.length = 0;
    await publishTrafficUpdate();
  }
  return { success: true };
});

ipcMain.handle('instability:export-logs', async (_event, recordId: string) => {
  const allTraffic = await getAllTrafficRecords();
  const record = allTraffic.find((item) => item.id === recordId);
  if (!record || !hasTrafficInstability(record)) {
    return { success: false, error: 'Instability record not found' };
  }

  const bundle = instabilityLog.buildExportBundle(
    record,
    allTraffic,
    await buildInstabilitySnapshot(),
    {
      version: app.getVersion(),
      platform: process.platform,
    },
  );

  const safePath = (record.path || 'instability').replace(/[^\w.-]+/g, '_').slice(0, 80);
  const defaultName = `mockforge-instability-${safePath}-${record.timestamp.replace(/[:.]/g, '-')}.json`;
  const result = await dialog.showSaveDialog(mainWindow!, {
    defaultPath: defaultName,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });

  if (result.canceled || !result.filePath) {
    return { success: false, cancelled: true };
  }

  writeFileSync(result.filePath, JSON.stringify(bundle, null, 2), 'utf8');

  const logFilePath = join(app.getPath('logs'), 'instability.log');
  if (existsSync(logFilePath)) {
    const logTail = readFileSync(logFilePath, 'utf8').split('\n').slice(-200).join('\n');
    writeFileSync(
      result.filePath.replace(/\.json$/i, '.log.txt'),
      logTail,
      'utf8',
    );
  }

  return { success: true, filePath: result.filePath };
});

function publishEnvironmentChange(focus: {
  openEditor: boolean;
  selectedRouteId?: string | null;
  editorTab?: EnvironmentChangedPayload['editorTab'];
}): void {
  const payload: EnvironmentChangedPayload = {
    environments: envStorage.list(),
    currentEnvironment,
    openEditor: focus.openEditor,
    selectedRouteId: focus.selectedRouteId,
    editorTab: focus.editorTab,
  };
  mainWindow?.webContents.send('environment:changed', payload);
}

async function syncRunningEnvironment(env: Environment): Promise<void> {
  if (!processManager.isRunning()) return;
  const upstream = resolveUpstream(env);
  const synced = { ...env, upstream };
  await getAdapter().syncEnvironment(synced);
  await syncProxyRouting(synced);
}

/**
 * Apply an environment change while the server runs. A port change cannot
 * be synced live — MockServer/proxy still listen on the old ports and the
 * adapter would talk to the new internal port where nothing listens
 * (ECONNREFUSED, server left half-switched). Restart instead, mirroring
 * the MCP mutation path. `prepare` runs after the old server stops and
 * must make the new environment current (and persisted) before restart.
 */
async function applyEnvironmentWhileRunning(
  nextPort: number,
  prepare: () => Environment,
): Promise<Environment> {
  const wasRunning = processManager.isRunning();
  const previousPort = getPublicPort();
  const restart = wasRunning && nextPort !== previousPort;
  if (restart) await stopMockServer();
  const prepared = prepare();
  if (restart) {
    const started = await startMockServer();
    if (!started.success) {
      throw new Error(started.error || 'Failed to restart MockServer on the new port');
    }
  } else if (wasRunning) {
    await syncRunningEnvironment(prepared);
  }
  notifyServerStatusChanged();
  return prepared;
}

function saveEnvironmentFromMcp(env: Environment): Environment {
  const disk = envStorage.get(env.id);
  const prepared = prepareEnvironment(bumpEnvironmentRevision(env, disk?.revision));
  envStorage.save(prepared);
  if (currentEnvironment?.id === prepared.id) currentEnvironment = prepared;
  return prepared;
}

async function applyMcpMutation(mutation: McpMutation): Promise<McpMutationSuccess> {
  const listed = envStorage.list();
  const environments = listed.map((env) => {
    if (
      currentEnvironment
      && env.id === currentEnvironment.id
      && (currentEnvironment.revision ?? 0) >= (env.revision ?? 0)
    ) {
      return currentEnvironment;
    }
    return env;
  });

  const previous = currentEnvironment;
  const wasRunning = isServerRunning();
  const outcome = applyEnvironmentMutation(environments, mutation, previous?.id ?? null);
  const nextCurrentId = outcome.switchCurrent
    ? outcome.currentEnvironmentId
    : previous?.id ?? null;
  const nextDraft = nextCurrentId
    ? outcome.environments.find((env) => env.id === nextCurrentId) ?? null
    : null;
  const restart = Boolean(wasRunning && previous && nextDraft && previous.port !== nextDraft.port);

  if (restart) await stopMockServer();

  for (const id of outcome.deleteIds) envStorage.delete(id);

  const saved = new Map<string, Environment>();
  for (const id of outcome.saveIds) {
    const env = outcome.environments.find((item) => item.id === id);
    if (!env) continue;
    saved.set(id, saveEnvironmentFromMcp(env));
  }

  if (previous && outcome.deleteIds.includes(previous.id)) {
    currentEnvironment = envStorage.getDefaultEnvironment();
  } else if (outcome.switchCurrent && outcome.currentEnvironmentId) {
    currentEnvironment = saved.get(outcome.currentEnvironmentId)
      ?? envStorage.get(outcome.currentEnvironmentId);
  } else if (previous && saved.has(previous.id)) {
    currentEnvironment = saved.get(previous.id) ?? currentEnvironment;
  }

  try {
    if (restart) {
      const started = await startMockServer();
      if (!started.success) {
        throw new Error(started.error || 'Failed to restart MockServer');
      }
    } else if (
      wasRunning
      && currentEnvironment
      && (outcome.switchCurrent || outcome.saveIds.includes(currentEnvironment.id))
    ) {
      await syncRunningEnvironment(currentEnvironment);
    }
  } finally {
    notifyServerStatusChanged();
    publishEnvironmentChange({
      openEditor: outcome.openEditor,
      selectedRouteId: outcome.replaceSelection ? outcome.selectedRouteId : undefined,
      editorTab: outcome.editorTab,
    });
  }

  const touchedId = outcome.saveIds[0] ?? outcome.currentEnvironmentId;
  const environment = touchedId
    ? saved.get(touchedId) ?? envStorage.get(touchedId)
    : currentEnvironment;

  return {
    ok: true,
    appliedLive: true,
    environment,
    route: outcome.route,
    openEditor: outcome.openEditor,
    selectedRouteId: outcome.replaceSelection ? outcome.selectedRouteId : null,
    editorTab: outcome.editorTab,
    message: describeMutationResult({
      openEditor: outcome.openEditor,
      route: outcome.route,
    }, true),
  };
}

ipcMain.handle('environment:list', () => envStorage.list());

ipcMain.handle('environment:get', (_e, id: string) => envStorage.get(id));

ipcMain.handle('environment:current', () => reloadCurrentEnvironment());

ipcMain.handle('environment:set-current', (_e, id: string) => enqueueEnvironmentWrite(async () => {
  const env = envStorage.get(id);
  if (!env) return null;
  return applyEnvironmentWhileRunning(env.port, () => applyEnvironment(env));
}));

ipcMain.handle('environment:create', (_e, name: string, port?: number) => enqueueEnvironmentWrite(async () => {
  // Do not make it current here: the UI activates explicitly via
  // set-current, which restarts the server when the port differs.
  // Switching current silently while running left status/proxy pointing
  // at different ports.
  return envStorage.create(name, port);
}));

ipcMain.handle('environment:save', (_e, env: Environment) => enqueueEnvironmentWrite(async (): Promise<EnvironmentSaveResult> => {
  const disk = envStorage.get(env.id);
  if (isStaleEnvironmentSave(env, disk)) {
    if (disk && currentEnvironment?.id === disk.id) currentEnvironment = disk;
    publishEnvironmentChange({ openEditor: false });
    return {
      environment: (disk && currentEnvironment?.id === disk.id ? currentEnvironment : disk) ?? env,
      applied: false,
    };
  }

  // Saving a non-current environment must not hijack the running one:
  // persist only, leave current/server untouched.
  if (currentEnvironment && env.id !== currentEnvironment.id) {
    const next = prepareEnvironment(env);
    envStorage.save(next);
    return { environment: next, applied: true };
  }
  const prepared = await applyEnvironmentWhileRunning(env.port, () => {
    const next = applyEnvironment(env);
    envStorage.save(next);
    return next;
  });
  return { environment: prepared, applied: true };
}));

ipcMain.handle('environment:delete', (_e, id: string) => enqueueEnvironmentWrite(async () => {
  envStorage.delete(id);
  if (currentEnvironment?.id === id) {
    currentEnvironment = envStorage.getDefaultEnvironment();
  }
  return currentEnvironment;
}));

ipcMain.handle('environment:duplicate', (_e, id: string, newName?: string) => enqueueEnvironmentWrite(async () => {
  return envStorage.duplicate(id, newName);
}));

ipcMain.handle('environment:rename', (_e, id: string, name: string) => enqueueEnvironmentWrite(async () => {
  const env = envStorage.get(id);
  if (!env) return null;
  env.name = name;
  envStorage.save(env);
  if (currentEnvironment?.id === id) currentEnvironment = env;
  return env;
}));

ipcMain.handle('environment:export', async (_e, id: string) => {
  const result = await dialog.showSaveDialog(mainWindow!, {
    title: 'Export Environment',
    defaultPath: `${envStorage.get(id)?.name || 'environment'}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (result.canceled || !result.filePath) return false;
  return envStorage.exportEnv(id, result.filePath);
});

ipcMain.handle('environment:import', async () => {
  const result = await dialog.showOpenDialog(mainWindow!, {
    title: 'Import Environment',
    filters: [{ name: 'JSON', extensions: ['json'] }],
    properties: ['openFile'],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return envStorage.importEnv(result.filePaths[0]);
});

ipcMain.handle('route:create-from-request', (_e, captured: CapturedRequest, kind: MockKind = 'response') => enqueueEnvironmentWrite(async () => {
  if (!currentEnvironment) return null;

  const route = upsertRouteFromCapturedRequest(currentEnvironment.routes, captured, kind);
  const routes = currentEnvironment.routes.some((r) => r.id === route.id)
    ? currentEnvironment.routes.map((r) => (r.id === route.id ? route : r))
    : [...currentEnvironment.routes, route];

  currentEnvironment = { ...currentEnvironment, routes };
  envStorage.save(currentEnvironment);

  if (processManager.isRunning()) {
    await getAdapter().syncEnvironment(currentEnvironment);
  }
  return route;
}));

ipcMain.handle('route:create-full-mock-from-request', (_e, captured: CapturedRequest) => enqueueEnvironmentWrite(async () => {
  if (!currentEnvironment) return null;

  const route = createFullMockRouteFromCaptured(currentEnvironment.routes, captured);
  const routes = currentEnvironment.routes.some((r) => r.id === route.id)
    ? currentEnvironment.routes.map((r) => (r.id === route.id ? route : r))
    : [...currentEnvironment.routes, route];

  currentEnvironment = { ...currentEnvironment, routes };
  envStorage.save(currentEnvironment);

  if (processManager.isRunning()) {
    await getAdapter().syncEnvironment(currentEnvironment);
  }
  return route;
}));

ipcMain.handle('route:create-full-mocks-from-requests', (_e, capturedList: CapturedRequest[]) => enqueueEnvironmentWrite(async () => {
  if (!currentEnvironment) return [];

  const { routes, added } = createFullMockRoutesFromCaptured(currentEnvironment.routes, capturedList);
  currentEnvironment = { ...currentEnvironment, routes };
  envStorage.save(currentEnvironment);

  if (processManager.isRunning()) {
    await getAdapter().syncEnvironment(currentEnvironment);
  }
  return added;
}));

ipcMain.handle('route:preview-expectation', (_e, route: Route) => {
  return routeToExpectation(route);
});

ipcMain.handle('route:execute', async (_e, routeInput: Route) => {
  if (!isServerRunning()) {
    return { success: false, error: 'Server is not running. Start the server first.' };
  }

  const env = reloadCurrentEnvironment();
  if (!env) {
    return { success: false, error: 'No environment loaded' };
  }

  const route = env.routes.some((item) => item.id === routeInput.id)
    ? { ...env.routes.find((item) => item.id === routeInput.id)!, ...routeInput }
    : routeInput;

  const deps = {
    port: getPublicPort(),
    adapter: getAdapter(),
    syncProxyRouting: syncProxyRouting,
  };

  try {
    const result = await executeRoute(route, env, deps);

    if (result.success && result.requestId) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      await publishTrafficUpdate();

      const mockServerTraffic = enrichTraffic(await getAdapter().getRecordedRequests());
      const passthroughTraffic = enrichTraffic(tcpProxy.getPassthroughTraffic());
      const record = dedupeTrafficRecords([...passthroughTraffic, ...mockServerTraffic])
        .find((item) => item.id === result.requestId || getTraceId(item) === result.requestId);

      return {
        success: true,
        requestId: result.requestId,
        record: record ? { ...record, forcedExecution: true } : undefined,
      };
    }

    return result;
  } finally {
    await restoreExecutionEnvironment(env, deps);
  }
});

ipcMain.handle('expectations:sync', async () => {
  if (!currentEnvironment || !isServerRunning()) return;
  // Manual resync must bypass the unchanged-hash skip: the point is to
  // recover when MockServer state drifted from the environment.
  await getAdapter().syncEnvironment(currentEnvironment, { force: true });
});

ipcMain.handle('mcp:list-clients', () => listDetectedClients());

ipcMain.handle('mcp:setup', (_e, clientId: McpClientId) => setupClient(clientId));

ipcMain.handle('mcp:remove', (_e, clientId: McpClientId) => removeClient(clientId));

ipcMain.handle('mcp:get-manual-config', () => getManualConfig());

ipcMain.handle('mcp:is-ready', () => canExecuteMcpServer());

ipcMain.handle('updates:check', () => checkForAppUpdate());

const githubFeedback = new GitHubFeedbackClient({
  clientId: process.env.MOCKFORGE_GITHUB_CLIENT_ID || GITHUB_FEEDBACK_CLIENT_ID,
  owner: GITHUB_FEEDBACK_OWNER,
  repo: GITHUB_FEEDBACK_REPO,
  fetchImpl: fetch,
  loadAuth: loadGitHubFeedbackAuth,
  saveAuth: saveGitHubFeedbackAuth,
  openExternal: (url) => shell.openExternal(url),
  copyText: (text) => clipboard.writeText(text),
  sleep: interruptibleSleep,
  now: () => Date.now(),
  context: () => ({
    appVersion: packageJson.version,
    electronVersion: process.versions.electron ?? 'unknown',
    os: {
      platform: process.platform,
      release: release(),
      arch: arch(),
    },
  }),
});

ipcMain.handle('feedback:status', () => githubFeedback.status());

ipcMain.handle('feedback:sign-in', () => githubFeedback.beginSignIn((event) => {
  if (!mainWindow) return;
  if (event.type === 'success') {
    mainWindow.webContents.send('feedback:signed-in', event.status);
    return;
  }
  mainWindow.webContents.send('feedback:sign-in-failed', {
    error: event.error,
    detail: event.detail,
  });
}));

ipcMain.handle('feedback:cancel-sign-in', () => githubFeedback.cancelSignIn());

ipcMain.handle('feedback:sign-out', () => githubFeedback.signOut());

ipcMain.handle('feedback:submit', (_e, input: { title: string; description: string; locale: string }) => {
  return githubFeedback.submit(input);
});

ipcMain.handle('feedback:open', (_e, url: string) => githubFeedback.open(url));

ipcMain.handle('feedback:star-state', () => githubFeedback.starState());

ipcMain.handle('feedback:set-starred', (_e, starred: boolean) => githubFeedback.setStarred(starred));

ipcMain.handle('updates:apply', async (_event, locale?: string) => {
  try {
    return await applyAppUpdate(
      (percent) => {
        mainWindow?.webContents.send('updates:progress', percent);
      },
      async () => {
        stopTrafficPolling();
        stopAdbPolling();
        await scrcpyMirrorService.stop();
        await removeAdbReverse(getPublicPort());
        await tcpProxy.stop();
        await processManager.stop();
      },
      locale,
    );
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
});
