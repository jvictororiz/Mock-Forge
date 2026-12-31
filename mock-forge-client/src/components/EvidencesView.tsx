import { useI18n } from '../hooks/useI18n';

export function EvidencesView() {
  const { t } = useI18n();

  return (
    <div style={styles.wrap}>
      <h2 style={styles.title}>{t.evidences.title}</h2>
      <p style={styles.body}>{t.evidences.body}</p>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrap: {
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    padding: 32,
    textAlign: 'center',
  },
  title: {
    margin: 0,
    fontSize: 22,
    fontWeight: 700,
  },
  body: {
    margin: 0,
    maxWidth: 520,
    lineHeight: 1.6,
    opacity: 0.75,
  },
};
