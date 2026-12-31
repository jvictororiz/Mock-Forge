type DeepLinkListener = (uri: string) => void;

const deepLinkListeners = new Set<DeepLinkListener>();

/** Deep links opened through MockForge, for evidence recording. */
export function emitEvidenceDeepLink(uri: string): void {
  for (const listener of deepLinkListeners) listener(uri);
}

export function onEvidenceDeepLink(listener: DeepLinkListener): () => void {
  deepLinkListeners.add(listener);
  return () => deepLinkListeners.delete(listener);
}
