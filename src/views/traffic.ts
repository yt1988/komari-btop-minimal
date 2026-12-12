import { updateClass, updateText } from './dom';
import { cachedScaled, formatTraffic } from '../format';
import type { NodeState } from '../domain';
import { getTrafficPresentation } from '../traffic';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

const rules = {
  sum: ['↕', 'Upload plus download', '上传和下载相加'],
  up: ['↑', 'Upload only', '只计上传'],
  down: ['↓', 'Download only', '只计下载'],
  max: ['MAX', 'Higher of upload and download', '取上传和下载中的较大值'],
  min: ['MIN', 'Lower of upload and download', '取上传和下载中的较小值'],
} as const;

const FILL_STEPS = 4096;

export function createTrafficCell(className = 'traffic') {
  const cell = element('div', className);
  cell.dataset.mobileLabel = 'TRAFFIC';
  const current = element('div', 'traffic-current');
  const totals = (['down', 'up'] as const).map((direction) => {
    const total = element('span', `direction ${direction}`);
    const arrow = element('span', 'direction-arrow');
    arrow.textContent = direction === 'down' ? '↓' : '↑';
    const text = element('span', 'direction-value');
    total.append(arrow, text);
    current.append(total);
    return { direction, total, text, format: cachedScaled(formatTraffic, 4) };
  });

  const limitRow = element('div', 'traffic-limit');
  const progress = element('span', 'traffic-progress');
  const rule = element('span', 'traffic-rule');
  rule.setAttribute('role', 'img');
  const symbol = element('span', 'traffic-rule-symbol');
  rule.append(symbol);

  const track = element('span', 'limit-track');
  const fill = element('span', 'limit-fill');
  track.append(fill);
  const usage = element('span', 'limit-text');
  progress.append(rule, track);
  limitRow.append(progress, usage);
  cell.append(current, limitRow);
  const formatUsed = cachedScaled(formatTraffic, 4);
  const formatLimit = cachedScaled(formatTraffic, 4);
  let previousFill: number | undefined;
  const chinese = /^zh(?:-|$)/i.test(navigator.language);

  return {
    cell,
    update(node: NodeState): void {
      const network = node.report?.network;
      for (const { direction, total, text, format } of totals) {
        const value = direction === 'up' ? network?.totalUp : network?.totalDown;
        const tone = !node.online ? 'danger' : typeof value === 'number' && value >= 0 ? 'ok' : 'muted';
        updateClass(total, `direction ${direction} ${tone}`);
        updateText(text, format(value));
      }
      const mode = node.metadata.trafficLimitType;
      const display = getTrafficPresentation(
        { up: network?.totalUp ?? null, down: network?.totalDown ?? null },
        node.metadata.trafficLimit,
        mode,
      );
      const empty = !display.limited || display.used === null;
      const tone = empty ? 'is-empty' : !node.online || display.ratio >= 0.95 ? 'danger' : display.tone === 'warning' ? 'warn' : '';
      updateClass(limitRow, `traffic-limit ${tone}`);
      const [icon, english, chineseLabel] = mode === 'sum' || mode === 'up' || mode === 'down' || mode === 'min'
        ? rules[mode] : rules.max;
      const label = chinese ? chineseLabel : english;
      if (symbol.textContent !== icon) {
        symbol.textContent = icon;
        symbol.classList.toggle('traffic-rule-word', icon === 'MIN' || icon === 'MAX');
        rule.setAttribute('aria-label', label);
      }
      // Byte counters often move by less than a visible fraction of the track.
      const fillStep = Math.round(display.ratio * FILL_STEPS);
      if (previousFill !== fillStep) {
        fill.style.transform = `scaleX(${fillStep / FILL_STEPS})`;
        previousFill = fillStep;
      }
      updateText(usage, `${formatUsed(display.used)} / ${formatLimit(display.limit)}`);
    },
  };
}
