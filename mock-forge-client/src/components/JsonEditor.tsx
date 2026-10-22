import React, {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type * as Monaco from 'monaco-editor';
import type { JsonEditorStatus } from '../../shared/jsonFormat';
import { JsonEditorFloatingActions } from './JsonEditorFloatingActions';
import { ErrorBoundary } from './ErrorBoundary';
import { useDebouncedCallback } from '../hooks/useDebouncedCallback';
import { useMonacoReady } from '../hooks/useMonacoReady';
import {
  bindMonacoContainerLayout,
  buildMonacoJsonOptions,
  ensureMockforgeMonacoTheme,
  getMonacoJsonViewportHeight,
  registerMonacoJsonEditor,
  replaceMonacoEditorValue,
  setupMonacoJsonWorkerValidation,
  setupMonacoScrollChaining,
} from '../utils/monacoJsonEditor';

const PARENT_SYNC_DEBOUNCE_MS = 1000;
const MonacoEditor = lazy(() => import('@monaco-editor/react'));

function containsNonWhitespace(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code !== 32 && code !== 9 && code !== 10 && code !== 13) return true;
  }
  return false;
}

export const JsonEditor = memo(function JsonEditor({
  value,
  onChange,
  onValidationChange,
  syncKey = 'json',
  minRows = 6,
  placeholder,
  fillViewport = false,
}: {
  value: string;
  onChange: (value: string) => void;
  onValidationChange?: (status: JsonEditorStatus | undefined) => void;
  syncKey?: string;
  minRows?: number;
  placeholder?: string;
  fillViewport?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const registerCleanupRef = useRef<(() => void) | null>(null);
  const scrollCleanupRef = useRef<(() => void) | null>(null);
  const layoutCleanupRef = useRef<(() => void) | null>(null);
  const lastExternalValueRef = useRef(value);
  const acceptedValueRef = useRef(value);
  const syncKeyRef = useRef(syncKey);
  const valueRef = useRef(value);
  const applyingExternalRef = useRef(false);
  const onChangeRef = useRef(onChange);
  const onValidationChangeRef = useRef(onValidationChange);
  onValidationChangeRef.current = onValidationChange;

  const [hasText, setHasText] = useState(() => containsNonWhitespace(value));
  const [canFormat, setCanFormat] = useState(false);
  const [canRepair, setCanRepair] = useState(false);
  const monacoReady = useMonacoReady();
  const frameHeight = getMonacoJsonViewportHeight(minRows);

  const debouncedOnChange = useDebouncedCallback((next: string) => {
    onChangeRef.current(next);
  }, PARENT_SYNC_DEBOUNCE_MS);

  const editorOptions = useMemo(
    () => ({
      ...buildMonacoJsonOptions(false),
      ariaLabel: placeholder || 'JSON editor',
    }),
    [placeholder],
  );

  const syncToParent = useCallback((next: string) => {
    lastExternalValueRef.current = next;
    debouncedOnChange(next);
  }, [debouncedOnChange]);

  const flushToParent = useCallback(() => {
    debouncedOnChange.flush();
  }, [debouncedOnChange]);

  const applyExternalValue = useCallback((next: string) => {
    acceptedValueRef.current = next;
    lastExternalValueRef.current = next;
    valueRef.current = next;
    const nextHasText = containsNonWhitespace(next);
    setHasText((current) => (current === nextHasText ? current : nextHasText));
    const editor = editorRef.current;
    if (!editor || editor.getValue() === next) return;
    applyingExternalRef.current = true;
    replaceMonacoEditorValue(editor, next);
    applyingExternalRef.current = false;
  }, []);

  useLayoutEffect(() => {
    const keyChanged = syncKey !== syncKeyRef.current;
    if (keyChanged) {
      syncKeyRef.current = syncKey;
      acceptedValueRef.current = value;
      lastExternalValueRef.current = value;
      valueRef.current = value;
      const nextHasText = containsNonWhitespace(value);
      setHasText((current) => (current === nextHasText ? current : nextHasText));
    } else if (value !== acceptedValueRef.current) {
      const editorValue = editorRef.current?.getValue();
      const dirty = editorValue !== undefined && editorValue !== acceptedValueRef.current;
      if (!dirty || editorValue === value) {
        applyExternalValue(value);
      }
    }
    onChangeRef.current = onChange;

    return () => {
      debouncedOnChange.flush();
    };
  }, [applyExternalValue, debouncedOnChange, onChange, syncKey, value]);

  const applyEditorValue = useCallback((next: string) => {
    acceptedValueRef.current = next;
    lastExternalValueRef.current = next;
    valueRef.current = next;
    const nextHasText = containsNonWhitespace(next);
    setHasText((current) => (current === nextHasText ? current : nextHasText));
    if (editorRef.current) {
      applyingExternalRef.current = true;
      replaceMonacoEditorValue(editorRef.current, next);
      applyingExternalRef.current = false;
    }
    debouncedOnChange.cancel();
    onChangeRef.current(next);
  }, [debouncedOnChange]);

  const readEditorValue = useCallback(() => (
    editorRef.current?.getValue() ?? valueRef.current
  ), []);

  const handleMount = useCallback((editor: Monaco.editor.IStandaloneCodeEditor, monaco: typeof Monaco) => {
    editorRef.current = editor;
    ensureMockforgeMonacoTheme(monaco);
    monaco.editor.setTheme('mockforge');
    cleanupRef.current?.();
    cleanupRef.current = setupMonacoJsonWorkerValidation(editor, monaco, (status) => {
      onValidationChangeRef.current?.(status);
      setCanFormat(status === 'valid');
      setCanRepair(status === 'invalid');
    });
    registerCleanupRef.current?.();
    registerCleanupRef.current = registerMonacoJsonEditor(editor);
    scrollCleanupRef.current?.();
    scrollCleanupRef.current = setupMonacoScrollChaining(editor);
    layoutCleanupRef.current?.();
    layoutCleanupRef.current = bindMonacoContainerLayout(editor);
  }, []);

  useEffect(() => () => {
    registerCleanupRef.current?.();
    registerCleanupRef.current = null;
    layoutCleanupRef.current?.();
    layoutCleanupRef.current = null;
    cleanupRef.current?.();
    cleanupRef.current = null;
    scrollCleanupRef.current?.();
    scrollCleanupRef.current = null;
    editorRef.current = null;
  }, []);

  const handleChange = useCallback((next: string | undefined) => {
    if (applyingExternalRef.current || next === undefined) return;
    valueRef.current = next;
    const nextHasText = containsNonWhitespace(next);
    setHasText((current) => (current === nextHasText ? current : nextHasText));
    syncToParent(next);
  }, [syncToParent]);

  const frameStyle = fillViewport
    ? { ...styles.editorFrame, height: 'min(70vh, 640px)', minHeight: frameHeight }
    : { ...styles.editorFrame, height: frameHeight };

  const wrapperProps = useMemo(() => ({ onBlur: flushToParent }), [flushToParent]);

  return (
    <div ref={containerRef} style={styles.shell}>
      <JsonEditorFloatingActions
        containerRef={containerRef}
        visible={hasText}
        canFormat={canFormat}
        canRepair={canRepair}
        readValue={readEditorValue}
        onChange={applyEditorValue}
      />
      <div style={frameStyle}>
        <ErrorBoundary>
          {monacoReady ? (
            <Suspense fallback={<div style={{ ...styles.loading, minHeight: frameHeight }}>Loading editor…</div>}>
              <MonacoEditor
                key={syncKey}
                height="100%"
                defaultValue={value}
                language="json"
                theme="mockforge"
                beforeMount={ensureMockforgeMonacoTheme}
                onChange={handleChange}
                onMount={handleMount}
                options={editorOptions}
                loading={<div style={styles.loading}>Loading editor…</div>}
                wrapperProps={wrapperProps}
              />
            </Suspense>
          ) : (
            <div style={{ ...styles.loading, minHeight: frameHeight }}>Loading editor…</div>
          )}
        </ErrorBoundary>
      </div>
    </div>
  );
});

const styles: Record<string, React.CSSProperties> = {
  shell: {
    position: 'relative',
    width: '100%',
  },
  editorFrame: {
    border: '1px solid var(--border)',
    borderRadius: 'var(--radius)',
    overflow: 'hidden',
    background: 'var(--bg-primary)',
  },
  loading: {
    padding: '16px',
    color: 'var(--text-muted)',
    fontSize: '12px',
  },
};
