import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Header } from './components/Header';
import { TrafficLayout } from './components/TrafficLayout';
import { SettingsView } from './components/SettingsView';
import { FeedbackView } from './components/FeedbackView';
import { EnvironmentView } from './components/EnvironmentView';
import { EvidencesView } from './components/EvidencesView';
import { TabLoadingFallback } from './components/TabLoadingFallback';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Toast } from './components/Toast';
import { useAppStore } from './stores/appStore';
import { useUpdateStore } from './stores/updateStore';
import { UPDATE_CHECK_INTERVAL_MS } from '../shared/appUpdate';
import { useLocaleStore } from './stores/localeStore';
import { ensureCurrentEnvironment } from './utils/ensureEnvironment';
import { showToast } from './utils/notify';
import { hasTrafficInstability } from '../shared/trafficInstability';
import { getInstabilityToastMessage } from './utils/trafficInstabilityDisplay';
import { getTranslations } from './i18n';
import { handleMonacoReplaceShortcut } from './utils/monacoReplaceShortcut';

const EditorLayout = lazy(() => import('./components/EditorLayout').then((module) => ({
  default: module.EditorLayout,
})));

function PersistentPane({
  active,
  unmountOnHide = false,
  children,
}: {
  active: boolean;
  unmountOnHide?: boolean;
  children: React.ReactNode;
}) {
  const paneRef = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(active);

  useEffect(() => {
    if (!active || mounted) return;
    setMounted(true);
  }, [active, mounted]);

  useEffect(() => {
    if (active) return;
    const pane = paneRef.current;
    const focused = document.activeElement;
    if (pane && focused instanceof HTMLElement && pane.contains(focused)) {
      focused.blur();
    }
  }, [active]);

  if (!mounted) {
    if (!active) return null;
    return (
      <div style={styles.tabPane}>
        <TabLoadingFallback />
      </div>
    );
  }

  return (
    <div
      ref={paneRef}
      style={{
        ...styles.tabPane,
        display: active ? 'flex' : 'none',
      }}
    >
      {active || !unmountOnHide ? children : null}
    </div>
  );
}

export default function App() {
  const activeTab = useAppStore((state) => state.activeTab);
  const evidenceRecording = useAppStore((state) => state.evidenceRecording);
  const locale = useLocaleStore((state) => state.locale);

  useEffect(() => {
    document.documentElement.dataset.platform = window.mockforge.platform;
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    async function init() {
      const { setServerStatus, appendTraffic } = useAppStore.getState();
      try {
        const status = await window.mockforge.server.status();
        setServerStatus(status);

        if (status.running) {
          const traffic = await window.mockforge.traffic.get();
          if (traffic.length > 0) {
            appendTraffic(traffic);
          }
        }
      } catch (err) {
        console.error('Failed to initialize app state', err);
      }

      void ensureCurrentEnvironment();
      void useUpdateStore.getState().check();
    }
    init();

    const updateInterval = setInterval(() => {
      void useUpdateStore.getState().check({ background: true });
    }, UPDATE_CHECK_INTERVAL_MS);

    const unsubscribeEnv = window.mockforge.environment.onChanged((payload) => {
      useAppStore.getState().applyExternalEnvironmentChange(payload);
    });

    const unsubscribe = window.mockforge.traffic.onUpdate((requests) => {
      const previousIds = new Set(useAppStore.getState().traffic.map((record) => record.id));
      useAppStore.getState().appendTraffic(requests);
      const locale = useLocaleStore.getState().locale;
      const t = getTranslations(locale);
      for (const record of requests) {
        if (!previousIds.has(record.id) && hasTrafficInstability(record)) {
          showToast(getInstabilityToastMessage(record, t), 'error');
        }
      }
    });

    const statusInterval = setInterval(async () => {
      const status = await window.mockforge.server.status();
      useAppStore.getState().setServerStatus(status);
    }, 5000);

    // A .mockforge file opened via the OS is imported by the main
    // process; surface the result wherever the user currently is.
    const unsubscribeImported = window.mockforge.evidences.onImported((result) => {
      const t = getTranslations(useLocaleStore.getState().locale);
      if (result.success) {
        showToast(t.evidences.imported(result.name ?? ''), 'success');
      } else {
        showToast(result.error ? `${t.evidences.importFailed}: ${result.error}` : t.evidences.importFailed, 'error');
      }
    });

    const unsubscribeStopped = window.mockforge.server.onStopped(async (data) => {
      const status = await window.mockforge.server.status();
      useAppStore.getState().setServerStatus({
        ...status,
        lastError: data.error || status.lastError,
      });
    });

    const unsubscribeStatus = window.mockforge.server.onStatusChanged(async () => {
      const status = await window.mockforge.server.status();
      useAppStore.getState().setServerStatus(status);
    });

    return () => {
      unsubscribeEnv();
      unsubscribe();
      unsubscribeImported();
      unsubscribeStopped();
      unsubscribeStatus();
      clearInterval(statusInterval);
      clearInterval(updateInterval);
    };
  }, []);

  useEffect(() => {
    void import('./components/EditorLayout');
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      handleMonacoReplaceShortcut(event);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  return (
    <div style={styles.app}>
      <Header />
      <main style={styles.main}>
        <ErrorBoundary>
          <PersistentPane active={activeTab === 'traffic'} unmountOnHide={!evidenceRecording}>
            <TrafficLayout />
          </PersistentPane>
          <PersistentPane active={activeTab === 'settings'}>
            <SettingsView />
          </PersistentPane>
          <PersistentPane active={activeTab === 'environments'}>
            <EnvironmentView />
          </PersistentPane>
          <PersistentPane active={activeTab === 'editor'}>
            <Suspense fallback={<TabLoadingFallback />}>
              <EditorLayout />
            </Suspense>
          </PersistentPane>
          <PersistentPane active={activeTab === 'evidences'}>
            <EvidencesView />
          </PersistentPane>
          <PersistentPane active={activeTab === 'feedback'}>
            <FeedbackView />
          </PersistentPane>
        </ErrorBoundary>
      </main>
      <Toast />
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  app: {
    display: 'flex',
    flexDirection: 'column',
    height: '100vh',
    overflow: 'hidden',
  },
  main: {
    flex: 1,
    display: 'flex',
    overflow: 'hidden',
    minHeight: 0,
    minWidth: 0,
  },
  tabPane: {
    flex: 1,
    display: 'flex',
    minWidth: 0,
    minHeight: 0,
    overflow: 'hidden',
  },
};
