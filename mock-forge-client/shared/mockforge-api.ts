import type { Environment, Route, CapturedRequest, ServerStatus, AdbDevice, MockKind, MirrorStatus, MirrorTouchInput, MirrorScrollInput, MirrorKeyInput, MirrorCaptureResult } from './types';
import type { EnvironmentChangedPayload, EnvironmentSaveResult } from './mcpBridge';
import type { AppUpdateCheckResult } from './appUpdate';
import type { LogcatEntry } from './logcat';
import type { EvidenceEvent, EvidenceMeta, EvidenceRecord } from './evidence';
import type { AdbPairingStatus } from './adbPairing';
import type { McpClientId, McpClientInfo, McpIntegrationResult, McpManualConfig } from './mcpTypes';
import type { FeedbackErrorCode, GitHubFeedbackStatus } from './githubFeedback';

export interface MockForgeAPI {
  server: {
    status: () => Promise<ServerStatus>;
    start: () => Promise<{ success: boolean; error?: string }>;
    stop: () => Promise<{ success: boolean }>;
    onStopped: (callback: (data: { error?: string }) => void) => () => void;
    onStatusChanged: (callback: () => void) => () => void;
  };
  traffic: {
    get: () => Promise<CapturedRequest[]>;
    clear: () => Promise<{ success: boolean }>;
    onUpdate: (callback: (requests: CapturedRequest[]) => void) => () => void;
    exportInstabilityLogs: (recordId: string) => Promise<{
      success: boolean;
      filePath?: string;
      cancelled?: boolean;
      error?: string;
    }>;
  };
  environment: {
    list: () => Promise<Environment[]>;
    get: (id: string) => Promise<Environment | null>;
    current: () => Promise<Environment | null>;
    setCurrent: (id: string) => Promise<Environment | null>;
    create: (name: string, port?: number) => Promise<Environment>;
    save: (env: Environment) => Promise<EnvironmentSaveResult>;
    delete: (id: string) => Promise<Environment | null>;
    duplicate: (id: string, newName?: string) => Promise<Environment | null>;
    rename: (id: string, name: string) => Promise<Environment | null>;
    export: (id: string) => Promise<boolean>;
    import: () => Promise<Environment | null>;
    onChanged: (callback: (payload: EnvironmentChangedPayload) => void) => () => void;
  };
  route: {
    createFromRequest: (captured: CapturedRequest, kind?: MockKind) => Promise<Route | null>;
    createFullMockFromRequest: (captured: CapturedRequest) => Promise<Route | null>;
    createFullMocksFromRequests: (capturedList: CapturedRequest[]) => Promise<Route[]>;
    previewExpectation: (route: Route) => Promise<unknown>;
    execute: (route: Route) => Promise<{
      success: boolean;
      requestId?: string;
      record?: CapturedRequest;
      error?: string;
    }>;
  };
  expectations: {
    sync: () => Promise<void>;
  };
  adb: {
    list: () => Promise<AdbDevice[]>;
    connect: (address: string) => Promise<{ success: boolean; error?: string }>;
    connectDevice: (deviceId: string) => Promise<{ success: boolean; deviceId?: string; error?: string }>;
    setup: () => Promise<{ success: boolean; devices?: string[]; error?: string }>;
    openDeepLink: (deviceId: string, uri: string) => Promise<{ success: boolean; error?: string; output?: string }>;
    pairStart: () => Promise<AdbPairingStatus>;
    pairStop: () => Promise<{ success: boolean }>;
    pairManual: (hostPort: string, code: string) => Promise<AdbPairingStatus>;
    onPairStatus: (callback: (status: AdbPairingStatus) => void) => () => void;
  };
  logcat: {
    start: (deviceId: string) => Promise<{ success: boolean; error?: string }>;
    stop: () => Promise<{ success: boolean }>;
    onEntries: (callback: (entries: LogcatEntry[]) => void) => () => void;
  };
  evidences: {
    list: () => Promise<EvidenceMeta[]>;
    get: (id: string) => Promise<EvidenceRecord | null>;
    save: (input: {
      name: string;
      durationMs: number;
      deviceId: string | null;
      mimeType: string;
      events: EvidenceEvent[];
      video: ArrayBuffer;
    }) => Promise<EvidenceRecord>;
    delete: (id: string) => Promise<boolean>;
    /** 'video' saves only the .webm/.mp4; 'mockforge' saves the
     * single-file .mockforge bundle (video + timeline) MockForge reads. */
    export: (id: string, format: 'video' | 'mockforge') => Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }>;
    /** Pick a .mockforge file and import it into the library. */
    import: () => Promise<{ success: boolean; canceled?: boolean; record?: EvidenceRecord; error?: string }>;
    /** Copy the evidence video file to the clipboard for sharing. */
    copyVideo: (id: string) => Promise<{ success: boolean; error?: string }>;
    /** Fires when a .mockforge file opened via the OS was imported. */
    onImported: (callback: (result: { success: boolean; name?: string; error?: string }) => void) => () => void;
  };
  mirror: {
    status: () => Promise<MirrorStatus>;
    start: (deviceId?: string) => Promise<{ success: boolean; error?: string }>;
    stop: () => Promise<{ success: boolean }>;
    injectTouch: (input: MirrorTouchInput) => Promise<{ success: boolean }>;
    injectScroll: (input: MirrorScrollInput) => Promise<{ success: boolean }>;
    injectText: (text: string) => Promise<{ success: boolean }>;
    injectKey: (input: MirrorKeyInput) => Promise<{ success: boolean }>;
    copyScreenshot: (pngBase64: string) => Promise<{ success: boolean; error?: string }>;
    saveScreenshot: (pngBase64: string, defaultName?: string) => Promise<MirrorCaptureResult>;
    copyRecording: (data: ArrayBuffer, mimeType: string, defaultName?: string) => Promise<{ success: boolean; error?: string }>;
    saveRecording: (data: ArrayBuffer, mimeType: string, defaultName?: string) => Promise<MirrorCaptureResult>;
    onChunk: (callback: (chunk: Uint8Array) => void) => () => void;
    onState: (callback: (status: MirrorStatus) => void) => () => void;
  };
  mcp: {
    listClients: () => Promise<McpClientInfo[]>;
    setup: (clientId: McpClientId) => Promise<McpIntegrationResult>;
    remove: (clientId: McpClientId) => Promise<McpIntegrationResult>;
    getManualConfig: () => Promise<McpManualConfig>;
    isReady: () => Promise<boolean>;
  };
  updates: {
    check: () => Promise<AppUpdateCheckResult>;
    apply: (locale?: string) => Promise<{ success: boolean; error?: string; openedReleasePage?: boolean }>;
    onProgress: (callback: (percent: number | null) => void) => () => void;
  };
  feedback: {
    status: () => Promise<GitHubFeedbackStatus>;
    signIn: () => Promise<
      | { ok: true; userCode: string; verificationUri: string; expiresIn: number }
      | { ok: false; error: FeedbackErrorCode; detail?: string }
    >;
    cancelSignIn: () => Promise<GitHubFeedbackStatus>;
    signOut: () => Promise<GitHubFeedbackStatus>;
    submit: (input: { title: string; description: string; locale: string }) => Promise<
      | { ok: true; number: number; url: string }
      | { ok: false; error: FeedbackErrorCode; detail?: string }
    >;
    open: (url: string) => Promise<boolean>;
    starState: () => Promise<
      | { ok: true; starred: boolean; count?: number }
      | { ok: false; error: 'unauthenticated' | 'forbidden' | 'network' | 'unknown' }
    >;
    setStarred: (starred: boolean) => Promise<
      | { ok: true; starred: boolean; count?: number }
      | { ok: false; error: 'unauthenticated' | 'forbidden' | 'network' | 'unknown' }
    >;
    onSignedIn: (callback: (status: GitHubFeedbackStatus) => void) => () => void;
    onSignInFailed: (callback: (failure: { error: FeedbackErrorCode; detail?: string }) => void) => () => void;
  };
  platform: NodeJS.Platform;
}
