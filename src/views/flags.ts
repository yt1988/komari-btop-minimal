import { regionFlagUrl } from '../region';

// Reuse loaded images across views, even when the host sends Cache-Control:
// no-store. Detach first so a pooled image cannot retain a row or a chart.
const spare = new Map<string, HTMLImageElement[]>();
const capacity = 256;
let count = 0;

export function releaseFlags(container: Element): void {
  for (const image of Array.from(container.querySelectorAll<HTMLImageElement>('img.node-flag, img.detail-flag'))) {
    image.remove();
    if (count >= capacity || image.dataset.fallback) continue;
    const group = spare.get(image.title) ?? [];
    group.push(image);
    spare.set(image.title, group);
    count++;
  }
}

export function takeFlag(code: string, location: 'list' | 'detail' | 'menu'): HTMLImageElement {
  const group = spare.get(code);
  let image = group?.pop();
  if (image) {
    count--;
    if (!group?.length) spare.delete(code);
  } else {
    image = new Image();
    image.title = code;
    image.addEventListener('error', fallback, { once: true });
    image.src = regionFlagUrl(code);
  }
  image.className = location === 'detail' ? 'detail-flag' : 'node-flag';
  image.alt = location === 'menu' ? '' : `${code} flag`;
  return image;
}

function fallback(this: HTMLImageElement): void {
  this.dataset.fallback = 'true';
  const url = regionFlagUrl('');
  if (this.getAttribute('src') !== url) this.src = url;
}

export function clearFlags(): void {
  spare.clear();
  count = 0;
}
