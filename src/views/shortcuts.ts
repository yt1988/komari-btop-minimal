import { LATENCY_RANGES } from '../latency';
import type { HistoryMetric } from '../domain';
import { metricOrder } from './metricMenu';
import type { ChartCursor } from './chart';
import type { Route } from '../router';

type Controls = {
  ready(): boolean;
  route(): Route;
  selectMetric(metric: HistoryMetric): void;
  selectRange(hours: number): void;
  hours(): number;
  back(): void;
  switchBy(delta: number): void;
  menu(): HTMLElement | null;
  closeMenu(): void;
  render(): void;
  cursor: ChartCursor;
};

export function installShortcuts(root: HTMLElement, controls: Controls) {
  const search = document.createElement('input');
  search.className = 'node-search';
  search.placeholder = 'search';
  search.setAttribute('aria-label', 'Search nodes');
  search.autocomplete = 'off';
  search.spellcheck = false;
  const field = document.createElement('span');
  field.className = 'search-field';
  field.hidden = true;
  const clear = document.createElement('button');
  clear.className = 'search-clear';
  clear.type = 'button';
  clear.textContent = '×';
  clear.setAttribute('aria-label', 'Clear search');
  clear.hidden = true;
  field.append(search, clear);
  const prompt = root.querySelector<HTMLElement>('.header > div')!;
  prompt.append(field);
  const help = document.createElement('dialog');
  help.className = 'shortcuts';
  help.setAttribute('aria-label', 'Keyboard shortcuts');
  help.id = 'shortcut-help';
  help.innerHTML = `
    <button type="button" aria-label="Close">×</button>
    <strong>shortcuts</strong>
    <dl>
      <dt>/</dt><dd>search nodes</dd>
      <dt>↑ ↓</dt><dd>select node</dd>
      <dt>Enter</dt><dd>open node</dd>
      <dt>J K</dt><dd>next / previous node</dd>
      <dt>1 2</dt><dd>CPU / MEM</dd>
      <dt>3 4</dt><dd>NETWORK / LATENCY</dd>
      <dt>← →</dt><dd>history range</dd>
      <dt>tap</dt><dd>pin / release time</dd>
      <dt>Esc</dt><dd>cancel / back</dd>
      <dt>?</dt><dd>shortcuts</dd>
    </dl>`;
  root.append(help);
  const hint = document.createElement('button');
  hint.className = 'shortcut-hint';
  hint.type = 'button';
  hint.setAttribute('aria-label', 'Keyboard shortcuts');
  hint.setAttribute('aria-controls', help.id);
  hint.setAttribute('aria-haspopup', 'dialog');
  hint.setAttribute('aria-keyshortcuts', '?');
  hint.innerHTML = `
    <svg aria-hidden="true" focusable="false" viewBox="0 0 18 12" width="16" height="12" stroke="currentColor" fill="none" stroke-linecap="round">
      <rect x=".6" y=".6" width="16.8" height="10.8" rx="1.7"/>
      <path d="M3.2 3.5h.3m2.6 0h.3m2.5 0h.3m2.5 0h.3m2.5 0h.3M3.2 6h.3m2.6 0h.3m2.5 0h.3m2.5 0h.3m2.5 0h.3M6 8.6h6"/>
    </svg>`;
  root.querySelector('.header-tools')!.append(hint);
  const showHelp = () => {
    if (controls.menu()) controls.closeMenu();
    help.showModal();
  };
  hint.hidden = true;
  hint.onclick = showHelp;
  help.querySelector('button')!.onclick = () => help.close();
  help.addEventListener('click', event => {
    if (event.target !== help) return;
    const rect = help.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) help.close();
  });
  const hasTerm = () => search.value.trim().length > 0;
  search.oninput = () => {
    clear.hidden = !hasTerm();
    controls.render();
  };
  const names = () => Array.from(root.querySelectorAll<HTMLButtonElement>('.row .node-name'));
  let scroll = 0;
  let last = '';
  const toggle = root.querySelector<HTMLButtonElement>('.search-toggle')!;
  const openSearch = () => {
    field.hidden = false;
    search.focus();
    search.select();
  };
  const hideSearch = () => {
    field.hidden = true;
    clear.hidden = true;
    search.value = '';
  };
  const closeSearch = () => {
    const filtered = hasTerm();
    const restoreFocus = field.contains(document.activeElement);
    hideSearch();
    if (filtered) controls.render();
    if (restoreFocus) toggle.focus({ preventScroll: true });
  };
  search.onblur = () => {
    if (!hasTerm()) hideSearch();
  };
  clear.onclick = closeSearch;
  toggle.disabled = true;
  // Keep blur from closing an empty field before the same click toggles it.
  toggle.onmousedown = event => {
    if (document.activeElement === search) event.preventDefault();
  };
  toggle.onclick = () => field.hidden ? openSearch() : closeSearch();
  const reset = () => {
    hideSearch();
    scroll = 0;
    last = '';
    help.close();
  };
  function keydown(event: KeyboardEvent) {
    if (!controls.ready() || event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || help.open) return;
    const key = event.key === 'J' || event.key === 'K' ? event.key.toLowerCase() : event.key;
    const target = event.target;
    const route = controls.route();
    const menu = controls.menu();
    if (menu) {
      if (key === 'Escape') controls.closeMenu();
      else if (key === 'ArrowDown' || key === 'ArrowUp') {
        // The switcher itself handles arrow keys once it has focus.
        menu.querySelector<HTMLButtonElement>('.is-current')?.focus();
      } else return;
      event.preventDefault();
      return;
    }
    if (target instanceof HTMLElement && target !== search && target.closest('input, textarea, select, [contenteditable], [role="menu"]')) return;
    if (target === search && !['Escape', 'Enter', 'ArrowUp', 'ArrowDown'].includes(key)) return;
    if (key === '?') showHelp();
    else if (route.type === 'nodes') {
      if (key === '/') {
        openSearch();
      } else if (key === 'Escape' && !field.hidden) {
        closeSearch();
      } else if (key === 'Enter' && target === search) {
        if (hasTerm()) names()[0]?.click();
        else closeSearch();
      } else if (key === 'ArrowDown' || key === 'ArrowUp') {
        const items = names();
        const index = items.findIndex(item => item === target);
        if (index === 0 && !field.hidden && key === 'ArrowUp') search.focus();
        else items[index < 0 ? (key === 'ArrowUp' ? items.length - 1 : 0)
          : Math.min(items.length - 1, Math.max(0, index + (key === 'ArrowDown' ? 1 : -1)))]?.focus();
      } else return;
    } else if (key === 'Escape') {
      if (controls.cursor.locked !== null) {
        controls.cursor.release?.();
        controls.cursor.locked = null;
      } else controls.back();
    } else if (key === 'j' || key === 'k') controls.switchBy(key === 'j' ? 1 : -1);
    else if (/^[1-4]$/.test(key)) {
      const metric = metricOrder[Number(key) - 1];
      if (metric) controls.selectMetric(metric);
    } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const index = LATENCY_RANGES.findIndex(range => range.hours === controls.hours());
      const range = LATENCY_RANGES[index + (key === 'ArrowLeft' ? -1 : 1)];
      if (range) controls.selectRange(range.hours);
    } else return;
    event.preventDefault();
  }
  document.addEventListener('keydown', keydown);
  return {
    sync() {
      hint.hidden = !controls.ready();
      toggle.disabled = !controls.ready() || controls.route().type !== 'nodes';
    },
    term: () => search.value,
    leave(uuid: string) {
      scroll = window.scrollY;
      last = uuid;
      field.hidden = true;
      window.scrollTo(0, 0);
    },
    restore() {
      field.hidden = !hasTerm();
      names().find(item => item.closest<HTMLElement>('.row')?.dataset.nodeUuid === last)?.focus({ preventScroll: true });
      window.scrollTo(0, scroll);
    },
    reset,
    dispose() {
      document.removeEventListener('keydown', keydown);
      toggle.onclick = null;
      toggle.onmousedown = null;
      field.remove();
      hint.remove();
      help.remove();
    },
  };
}
