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
  analytics: '#a371f7',
  endpoint: '#58a6ff',
  error: '#f85149',
  deeplink: '#ffa657',
};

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

function eventHeight(event: EvidenceEvent): number {
  if (event.kind === 'analytics' && event.params && Object.keys(event.params).length > 0) {
    const rows = Math.ceil(Object.keys(event.params).length / 2);
    return 64 + rows * 46 + 18;
  }
  return event.subtitle ? 104 : 76;
}

function drawEvent(
  ctx: CanvasRenderingContext2D,
  event: EvidenceEvent,
  x: number,
  y: number,
  width: number,
  alpha: number,
  highlighted: boolean,
): number {
  const height = eventHeight(event);
  ctx.save();
  ctx.globalAlpha = alpha;
  if (highlighted) {
    ctx.fillStyle = PANEL;
    roundRect(ctx, x - 15, y - 12, width + 30, height, 16);
    ctx.fill();
    ctx.fillStyle = KIND_COLORS[event.kind];
    roundRect(ctx, x - 15, y - 12, 8, height, 4);
    ctx.fill();
  }

  ctx.fillStyle = MUTED;
  ctx.font = '26px sans-serif';
  ctx.fillText(formatRelativeTime(event.atMs), x, y + 36);

  const iconX = x + 150;
  ctx.fillStyle = KIND_COLORS[event.kind];
  if (event.kind === 'analytics') {
    [14, 24, 36].forEach((h, i) => {
      roundRect(ctx, iconX + i * 14, y + 36 - h, 10, h, 3);
      ctx.fill();
    });
  } else {
    ctx.font = 'bold 34px sans-serif';
    const glyph = event.kind === 'endpoint'
      ? (event.mocked === 'request' || event.mocked === 'both' ? '↑' : '↓')
      : event.kind === 'error' ? '!' : '↗';
    ctx.fillText(glyph, iconX, y + 36);
  }

  const textX = x + 215;
  ctx.fillStyle = TEXT;
  ctx.font = 'bold 34px sans-serif';
  const title = event.title.length > 52 ? `${event.title.slice(0, 51)}…` : event.title;
  ctx.fillText(title, textX, y + 34);
  if (event.source) {
    const titleWidth = ctx.measureText(title).width;
    ctx.fillStyle = KIND_COLORS[event.kind];
    ctx.font = '24px sans-serif';
    ctx.fillText(event.source, textX + titleWidth + 16, y + 34);
  }

  if (event.kind === 'analytics' && event.params && Object.keys(event.params).length > 0) {
    // Two columns of key=value chips with rounded outlines, fully readable
    // for item-by-item comparison with a product table.
    const entries = Object.entries(event.params);
    const colWidth = (width - 215) / 2;
    entries.forEach(([key, value], index) => {
      const cx = textX + (index % 2) * colWidth;
      const cy = y + 56 + Math.floor(index / 2) * 46;
      ctx.strokeStyle = '#46505a';
      ctx.lineWidth = 2;
      roundRect(ctx, cx - 14, cy - 6, colWidth - 40, 42, 12);
      ctx.stroke();
      ctx.font = 'bold 25px monospace';
      const maxValueWidth = colWidth - 90;
      let shownValue = value;
      while (shownValue.length > 1 && ctx.measureText(shownValue).width > maxValueWidth) {
        shownValue = `${shownValue.slice(0, -2)}…`;
      }
      const valueWidth = ctx.measureText(shownValue).width;
      ctx.font = '25px monospace';
      ctx.fillStyle = MUTED;
      let shownKey = key;
      const maxKeyWidth = colWidth - 74 - valueWidth - 24;
      while (shownKey.length > 1 && ctx.measureText(shownKey).width > maxKeyWidth) {
        shownKey = `${shownKey.slice(0, -2)}…`;
      }
      ctx.fillText(shownKey, cx, cy + 24);
      ctx.font = 'bold 25px monospace';
      ctx.fillStyle = '#e6edf3';
      ctx.fillText(shownValue, cx + colWidth - 74 - valueWidth, cy + 24);
    });
  } else if (event.subtitle) {
    ctx.fillStyle = '#aab4be';
    ctx.font = '25px sans-serif';
    const subtitle = event.subtitle.length > 78
      ? `${event.subtitle.slice(0, 77)}…`
      : event.subtitle;
    ctx.fillText(subtitle, textX, y + 78);
  }

  ctx.restore();
  return height + 14;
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
    const scale = Math.max(dw / deviceCanvas.width, dh / deviceCanvas.height);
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
  const allEvents = state.visibleEvents;
  const allHeights = allEvents.map((e) => eventHeight(e) + 14);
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
  events.forEach((event, index) => {
    const age = events.length - 1 - index;
    const alpha = age === 0 ? 1 : age === 1 ? 0.92 : age === 2 ? 0.75 : age === 3 ? 0.6 : 0.45;
    if (y + heights[index] > 150 && y < bottom) {
      drawEvent(ctx, event, tx, y, timelineWidth, alpha, age <= 1);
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
