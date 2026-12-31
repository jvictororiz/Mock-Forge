import {
  formatRelativeTime,
  type EvidenceEvent,
} from '../../shared/evidence';

export const EVIDENCE_WIDTH = 1920;
export const EVIDENCE_HEIGHT = 1080;

const BG = '#0d1117';
const PANEL = '#21262d';
const BORDER = '#30363d';
const TEXT = '#ffffff';
const MUTED = '#8b949e';
const KIND_COLORS: Record<EvidenceEvent['kind'], string> = {
  analytics: '#c084fc',
  endpoint: '#4da3ff',
  error: '#ff6b64',
  deeplink: '#ffb86b',
};
const KIND_TINTS: Record<EvidenceEvent['kind'], string> = {
  analytics: 'rgba(192,132,252,0.045)',
  endpoint: 'rgba(77,163,255,0.04)',
  error: 'rgba(255,107,100,0.045)',
  deeplink: 'rgba(255,184,107,0.045)',
};
const METHOD_COLORS: Record<string, string> = {
  GET: '#4da3ff',
  POST: '#3fb950',
  PUT: '#ffb86b',
  PATCH: '#ffb86b',
  DELETE: '#ff6b64',
};

function statusColor(status?: number): string {
  if (status == null || status === 0) return '#ff6b64';
  if (status < 300) return '#3fb950';
  if (status < 400) return '#4da3ff';
  if (status < 500) return '#ffb86b';
  return '#ff6b64';
}

/**
 * Pill label; returns its width. The type tag is drawn `prominent` — it is
 * the event's identity and the first thing the eye should land on — while
 * secondary pills (method, mock/forward) stay smaller and quieter.
 */
function drawPill(
  ctx: CanvasRenderingContext2D,
  label: string,
  x: number,
  y: number,
  color: string,
  filled = true,
  prominent = false,
): number {
  const fontSize = prominent ? 23 : 18;
  const height = prominent ? 40 : 30;
  const padX = prominent ? 18 : 13;
  ctx.font = `bold ${fontSize}px sans-serif`;
  const w = ctx.measureText(label).width + padX * 2;
  if (filled) {
    ctx.fillStyle = color;
    roundRect(ctx, x, y, w, height, height / 2);
    ctx.fill();
    ctx.fillStyle = '#0d1117';
  } else {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    roundRect(ctx, x, y, w, height, height / 2);
    ctx.stroke();
    ctx.fillStyle = color;
  }
  ctx.fillText(label, x + padX, y + height / 2 + fontSize * 0.36);
  return w;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, w: number, h: number, r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Params beyond this stay in the JSON sidecar/viewer; the video card
 * would otherwise grow taller than the whole timeline area. */
export const MAX_VIDEO_PARAMS = 16;

/**
 * Truncate to a pixel width with the ctx font already set. Binary search
 * over code points: the previous char-by-char loop was O(n^2) in
 * measureText and ran every animation frame, so one very long param
 * value could stall the recording; slicing by UTF-16 units also split
 * emoji surrogate pairs.
 */
export function truncateToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  const clean = String(text).replace(/\s+/g, ' ');
  if (maxWidth <= 0) return '…';
  if (ctx.measureText(clean).width <= maxWidth) return clean;
  const chars = Array.from(clean.slice(0, 400));
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${chars.slice(0, mid).join('')}…`).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return `${chars.slice(0, lo).join('')}…`;
}

export function evidenceEventHeight(event: EvidenceEvent): number {
  if (event.kind === 'analytics' && event.params && Object.keys(event.params).length > 0) {
    const shown = Math.min(Object.keys(event.params).length, MAX_VIDEO_PARAMS);
    const rows = Math.ceil(shown / 2);
    const overflowRow = Object.keys(event.params).length > MAX_VIDEO_PARAMS ? 44 : 0;
    return 76 + rows * 50 + overflowRow + 16;
  }
  return event.kind === 'endpoint' ? 122 : event.subtitle ? 122 : 92;
}

function eventHeight(event: EvidenceEvent): number {
  return evidenceEventHeight(event);
}

function drawEvent(
  ctx: CanvasRenderingContext2D,
  event: EvidenceEvent,
  x: number,
  y: number,
  width: number,
  alpha: number,
  highlighted: boolean,
  pt: boolean,
): number {
  const height = eventHeight(event);
  const color = KIND_COLORS[event.kind] ?? MUTED;
  // Timeline geometry: timestamp | rail+node | card.
  const railX = x + 138;
  const cardX = x + 178;
  const cardWidth = width - 178;
  ctx.save();
  ctx.globalAlpha = alpha;

  // Card with kind tint + colored left border; latest pops more.
  ctx.fillStyle = highlighted ? 'rgba(230,237,243,0.055)' : (KIND_TINTS[event.kind] ?? 'rgba(139,148,158,0.045)');
  roundRect(ctx, cardX, y - 12, cardWidth, height, 16);
  ctx.fill();
  if (highlighted) {
    ctx.strokeStyle = `${color}55`;
    ctx.lineWidth = 1.5;
    roundRect(ctx, cardX, y - 12, cardWidth, height, 16);
    ctx.stroke();
  }
  ctx.fillStyle = color;
  roundRect(ctx, cardX, y - 12, 6, height, 3);
  ctx.fill();

  // Timestamp left of the rail.
  ctx.fillStyle = '#c9d4e0';
  ctx.font = 'bold 25px monospace';
  ctx.fillText(formatRelativeTime(event.atMs), x, y + 36);

  // Node on the rail, with a soft glow for the latest event.
  if (highlighted) {
    ctx.fillStyle = `${color}44`;
    ctx.beginPath();
    ctx.arc(railX, y + 26, 22, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(railX, y + 26, highlighted ? 12 : 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = BG;
  ctx.beginPath();
  ctx.arc(railX, y + 26, 4.5, 0, Math.PI * 2);
  ctx.fill();

  const textX = cardX + 34;
  const badgeLabel = event.kind === 'analytics' ? 'ANALYTICS'
    : event.kind === 'endpoint' ? 'ENDPOINT'
      : event.kind === 'error' ? (pt ? 'ERRO' : 'ERROR')
        : 'DEEP LINK';
  const badgeWidth = drawPill(ctx, badgeLabel, textX, y, color, true, true);

  if (event.kind === 'endpoint') {
    // Method pill + mono path + colored status: unmistakably a network call.
    const method = (event.method ?? event.title.split(' ')[0] ?? '').toUpperCase();
    const path = event.path ?? event.title.replace(/^\S+\s+/, '').replace(/\s*→.*$/, '');
    let cursor = textX + badgeWidth + 22;
    if (method) {
      cursor += drawPill(ctx, method, cursor, y + 5, METHOD_COLORS[method] ?? '#8b949e') + 18;
    }
    ctx.fillStyle = TEXT;
    ctx.font = 'bold 33px monospace';
    // Reserve room for the status so a long path cannot push it off-card.
    const statusReserve = event.status != null ? 150 : 0;
    const shownPath = truncateToWidth(ctx, path, cardX + cardWidth - 24 - cursor - statusReserve);
    ctx.fillText(shownPath, cursor, y + 34);
    cursor += ctx.measureText(shownPath).width + 18;
    if (event.status != null) {
      ctx.fillStyle = statusColor(event.status);
      ctx.font = 'bold 33px monospace';
      ctx.fillText(`→ ${event.status}`, cursor, y + 34);
    }
    // Mock/forward badge + duration on the second line.
    let subX = textX;
    const mockLabel = event.mocked === 'both' ? 'MOCK REQUEST + RESPONSE'
      : event.mocked === 'request' ? 'MOCK REQUEST ↑'
        : event.mocked === 'response' ? 'MOCK RESPONSE ↓' : 'FORWARD';
    subX += drawPill(ctx, mockLabel, subX, y + 58, event.mocked ? '#3fb950' : '#8b949e', false) + 16;
    if (event.durationMs != null) {
      ctx.fillStyle = MUTED;
      ctx.font = '22px sans-serif';
      ctx.fillText(`${event.durationMs}ms`, subX, y + 81);
    }
  } else if (event.kind === 'analytics') {
    // Tag + event name + quiet source; borderless params below. No icon:
    // the tag already says what this is.
    const titleX = textX + badgeWidth + 22;
    ctx.fillStyle = TEXT;
    ctx.font = 'bold 34px sans-serif';
    const sourceReserve = event.source ? 170 : 0;
    const title = truncateToWidth(ctx, event.title, cardX + cardWidth - 24 - titleX - sourceReserve);
    ctx.fillText(title, titleX, y + 34);
    if (event.source) {
      const titleWidth = ctx.measureText(title).width;
      ctx.fillStyle = MUTED;
      ctx.font = '21px sans-serif';
      const source = truncateToWidth(ctx, event.source, cardX + cardWidth - 24 - (titleX + titleWidth + 16));
      ctx.fillText(source, titleX + titleWidth + 16, y + 34);
    }
    if (event.params && Object.keys(event.params).length > 0) {
      const allEntries = Object.entries(event.params);
      const entries = allEntries.slice(0, MAX_VIDEO_PARAMS);
      // Clean two-column key/value text, no chip borders: key muted on the
      // left of its column, value bright bold mono right-aligned, generous
      // gutter between columns so pairs stay item-by-item readable.
      const colGap = 72;
      const colWidth = (cardWidth - 68 - colGap) / 2;
      entries.forEach(([key, value], index) => {
        const cx = textX + (index % 2) * (colWidth + colGap);
        const baseline = y + 92 + Math.floor(index / 2) * 50;
        ctx.font = 'bold 24px monospace';
        const shownValue = truncateToWidth(ctx, String(value), colWidth * 0.55);
        const valueWidth = ctx.measureText(shownValue).width;
        ctx.font = '23px monospace';
        ctx.fillStyle = '#9aa7b4';
        const shownKey = truncateToWidth(ctx, key, colWidth - valueWidth - 28);
        ctx.fillText(shownKey, cx, baseline);
        ctx.font = 'bold 24px monospace';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(shownValue, cx + colWidth - valueWidth, baseline);
      });
      if (allEntries.length > MAX_VIDEO_PARAMS) {
        const rows = Math.ceil(entries.length / 2);
        ctx.fillStyle = MUTED;
        ctx.font = '23px sans-serif';
        const extra = allEntries.length - MAX_VIDEO_PARAMS;
        ctx.fillText(
          pt ? `+${extra} parâmetros no JSON da evidência` : `+${extra} params in the evidence JSON`,
          textX,
          y + 92 + rows * 50 - 6,
        );
      }
    }
  } else {
    ctx.fillStyle = TEXT;
    ctx.font = 'bold 34px sans-serif';
    const title = truncateToWidth(ctx, event.title, cardX + cardWidth - 24 - (textX + badgeWidth + 22));
    ctx.fillText(title, textX + badgeWidth + 22, y + 34);
    if (event.subtitle) {
      ctx.fillStyle = '#aeb9c6';
      ctx.font = '24px sans-serif';
      const subtitle = truncateToWidth(ctx, event.subtitle, cardWidth - 68);
      ctx.fillText(subtitle, textX, y + 84);
    }
  }

  ctx.restore();
  return height + 30;
}

export interface EvidenceFrameState {
  elapsedMs: number;
  /** Events already released by the pacing queue, oldest first. */
  visibleEvents: EvidenceEvent[];
  waitingCount: number;
  locale: string;
}

/** Draws one composed evidence frame: device left, timeline right, brand. */
export function drawEvidenceFrame(
  ctx: CanvasRenderingContext2D,
  deviceCanvas: HTMLCanvasElement,
  logo: HTMLImageElement | null,
  state: EvidenceFrameState,
): void {
  const pt = state.locale.toLowerCase().startsWith('pt');
  // Layout is designed in 1920x1080 space and scaled to the chosen size.
  ctx.save();
  ctx.scale(ctx.canvas.width / EVIDENCE_WIDTH, ctx.canvas.height / EVIDENCE_HEIGHT);
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, EVIDENCE_WIDTH, EVIDENCE_HEIGHT);

  // Device in phone frame, left.
  const dx = 70;
  const dy = 60;
  const dw = 500;
  const dh = 960;
  ctx.fillStyle = PANEL;
  roundRect(ctx, dx - 8, dy - 8, dw + 16, dh + 16, 44);
  ctx.fill();
  ctx.save();
  roundRect(ctx, dx, dy, dw, dh, 36);
  ctx.clip();
  ctx.fillStyle = '#000000';
  ctx.fillRect(dx, dy, dw, dh);
  if (deviceCanvas.width > 0 && deviceCanvas.height > 0) {
    // Fit, never crop: a landscape/rotated device must stay fully visible.
    const scale = Math.min(dw / deviceCanvas.width, dh / deviceCanvas.height);
    const w = deviceCanvas.width * scale;
    const h = deviceCanvas.height * scale;
    ctx.drawImage(deviceCanvas, dx + (dw - w) / 2, dy + (dh - h) / 2, w, h);
  }
  ctx.restore();

  // Header brand.
  const tx = 640;
  if (logo && logo.complete && logo.naturalWidth > 0) {
    ctx.drawImage(logo, tx, 52, 54, 54);
  }
  ctx.fillStyle = TEXT;
  ctx.font = 'bold 40px sans-serif';
  ctx.fillText('MockForge', tx + 70, 94);
  ctx.fillStyle = MUTED;
  ctx.font = '28px sans-serif';
  ctx.fillText(pt ? 'Evidência avançada' : 'Advanced evidence', tx + 330, 94);

  ctx.fillStyle = '#f85149';
  ctx.beginPath();
  ctx.arc(EVIDENCE_WIDTH - 286, 76, 14, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = TEXT;
  ctx.font = 'bold 30px sans-serif';
  ctx.fillText(`REC ${formatRelativeTime(state.elapsedMs)}`, EVIDENCE_WIDTH - 260, 88);

  ctx.strokeStyle = BORDER;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(tx, 135);
  ctx.lineTo(EVIDENCE_WIDTH - 70, 135);
  ctx.stroke();

  // Timeline: latest events anchored to the bottom, older fading upward.
  const timelineWidth = EVIDENCE_WIDTH - 70 - tx;
  const bottom = EVIDENCE_HEIGHT - 110;
  const allEvents = state.visibleEvents.slice(-40);
  const allHeights = allEvents.map((e) => eventHeight(e) + 30);
  // Keep only the latest events that fit; they anchor to the bottom.
  let startIndex = allEvents.length;
  let totalHeight = 0;
  for (let i = allEvents.length - 1; i >= 0; i -= 1) {
    if (totalHeight + allHeights[i] > bottom - 170 && startIndex < allEvents.length) break;
    totalHeight += allHeights[i];
    startIndex = i;
  }
  const events = allEvents.slice(startIndex);
  const heights = allHeights.slice(startIndex);
  ctx.save();
  ctx.beginPath();
  ctx.rect(tx - 20, 145, timelineWidth + 40, bottom - 145);
  ctx.clip();
  let y = bottom - totalHeight + 12;
  // Vertical timeline rail behind the event nodes.
  if (events.length > 0) {
    const railGradient = ctx.createLinearGradient(0, y, 0, bottom);
    railGradient.addColorStop(0, 'rgba(139,148,158,0.25)');
    railGradient.addColorStop(1, 'rgba(192,132,252,0.85)');
    ctx.strokeStyle = railGradient;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(tx + 138, Math.max(158, y + 26));
    ctx.lineTo(tx + 138, bottom - 30);
    ctx.stroke();
  }
  events.forEach((event, index) => {
    const age = events.length - 1 - index;
    // Barely-there fading: the timeline stays vivid like the mockup.
    const alpha = age === 0 ? 1 : age === 1 ? 0.97 : age === 2 ? 0.92 : age === 3 ? 0.87 : 0.82;
    if (y + heights[index] > 150 && y < bottom) {
      drawEvent(ctx, event, tx, y, timelineWidth, alpha, age === 0, pt);
    }
    y += heights[index];
  });
  ctx.restore();

  if (state.waitingCount > 0) {
    ctx.fillStyle = MUTED;
    ctx.font = '24px sans-serif';
    const label = pt
      ? `+${state.waitingCount} aguardando`
      : `+${state.waitingCount} waiting`;
    const labelWidth = ctx.measureText(label).width;
    ctx.fillStyle = BG;
    ctx.fillRect(EVIDENCE_WIDTH - 78 - labelWidth, 146, labelWidth + 16, 34);
    ctx.fillStyle = MUTED;
    ctx.fillText(label, EVIDENCE_WIDTH - 70 - labelWidth, 170);
  }

  // Footer brand.
  ctx.strokeStyle = BORDER;
  ctx.beginPath();
  ctx.moveTo(tx, EVIDENCE_HEIGHT - 78);
  ctx.lineTo(EVIDENCE_WIDTH - 70, EVIDENCE_HEIGHT - 78);
  ctx.stroke();
  if (logo && logo.complete && logo.naturalWidth > 0) {
    ctx.drawImage(logo, tx, EVIDENCE_HEIGHT - 62, 40, 40);
  }
  ctx.fillStyle = MUTED;
  ctx.font = '25px sans-serif';
  ctx.fillText(
    pt
      ? 'Gravado com MockForge — mock de request + response, logcat e analytics'
      : 'Recorded with MockForge — request + response mocking, logcat and analytics',
    tx + 52,
    EVIDENCE_HEIGHT - 34,
  );
  ctx.restore();
}
