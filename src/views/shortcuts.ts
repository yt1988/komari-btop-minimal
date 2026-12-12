import type { ChartCursor } from './chart';
import type { Route } from '../router';

type Controls = {
  ready(): boolean;
  route(): Route;
  switchBy(delta: number): void;
  menu(): HTMLElement | null;
  closeMenu(): void;
  render(): void;
  cursor: ChartCursor;
};

export function installShortcuts(root: HTMLElement, controls: Controls) {
  const search = document.createElement('input');
  search.className = 'node-search';
  search.placeholder = '/ search';
  search.setAttribute('aria-label', 'Search nodes');
  search.autocomplete = 'off';
  search.spellcheck = false;
  search.hidden = true;
  const prompt = root.querySelector<HTMLElement>('.header > div')!;
  prompt.append(search);
  const help = document.createElement('dialog');
  help.className = 'shortcuts';
  help.setAttribute('aria-label', 'Keyboard shortcuts');
  help.innerHTML = '<button type="button" aria-label="Close">×</button><strong>keys</strong><pre>/       search nodes\n↑ ↓     select node\nEnter   open node\nJ K     next / previous node\n1 2     CPU / MEM\n3 4     NETWORK / LATENCY\n← →     history range\nclick   lock / unlock time\nEsc     cancel / back\n?       keyboard help</pre>';
  root.append(help);
  help.querySelector('button')!.onclick = () => help.close();
  search.oninput = controls.render;
  const names = () => Array.from(root.querySelectorAll<HTMLButtonElement>('.row .node-name'));
  let scroll = 0;
  let last = '';
  let searching = false;
  const toggle = root.querySelector<HTMLButtonElement>('.search-toggle')!;
  const openSearch = () => {
    searching = true;
    search.hidden = false;
    search.focus();
    search.select();
  };
  const closeSearch = () => {
    searching = false;
    search.value = '';
    search.hidden = true;
    controls.render();
  };
  toggle.disabled = true;
  toggle.onclick = () => searching ? closeSearch() : openSearch();
  const reset = () => {
    search.hidden = true;
    search.value = '';
    searching = false;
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
    if (key === '?') help.showModal();
    else if (route.type === 'nodes') {
      if (key === '/') {
        openSearch();
      } else if (key === 'Escape' && searching) {
        closeSearch();
      } else if (key === 'Enter' && target === search) names()[0]?.click();
      else if (key === 'ArrowDown' || key === 'ArrowUp') {
        const items = names();
        const index = items.findIndex(item => item === target);
        if (index === 0 && searching && key === 'ArrowUp') search.focus();
        else items[index < 0 ? (key === 'ArrowUp' ? items.length - 1 : 0)
          : Math.min(items.length - 1, Math.max(0, index + (key === 'ArrowDown' ? 1 : -1)))]?.focus();
      } else return;
    } else if (key === 'Escape') {
      if (controls.cursor.locked !== null) {
        controls.cursor.release?.();
        controls.cursor.locked = null;
      } else root.querySelector<HTMLButtonElement>('.back')?.click();
    } else if (key === 'j' || key === 'k') controls.switchBy(key === 'j' ? 1 : -1);
    else if (/^[1-4]$/.test(key)) root.querySelectorAll<HTMLButtonElement>('.history-metric-option')[Number(key) - 1]?.click();
    else if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const ranges = Array.from(root.querySelectorAll<HTMLButtonElement>('.range'));
      const i = ranges.findIndex(button => button.getAttribute('aria-pressed') === 'true');
      if (i >= 0 && i < ranges.length) ranges[i + (key === 'ArrowLeft' ? -1 : 1)]?.click();
    } else return;
    event.preventDefault();
  }
  document.addEventListener('keydown', keydown);
  return {
    sync() {
      toggle.disabled = !controls.ready() || controls.route().type !== 'nodes';
    },
    term: () => search.value,
    leave(uuid: string) {
      scroll = window.scrollY;
      last = uuid;
      search.hidden = true;
      window.scrollTo(0, 0);
    },
    restore() {
      search.hidden = !searching;
      names().find(item => item.closest<HTMLElement>('.row')?.dataset.nodeUuid === last)?.focus({ preventScroll: true });
      window.scrollTo(0, scroll);
    },
    reset,
    dispose() {
      document.removeEventListener('keydown', keydown);
      toggle.onclick = null;
      search.remove();
      help.remove();
    },
  };
}
