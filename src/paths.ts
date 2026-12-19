// index.html establishes the mount before the browser resolves the Vite entry.
export const mount = typeof document === 'undefined' ? '' : new URL(document.baseURI).pathname.replace(/\/$/, '');

export function sitePath(path: string): string {
  return mount + path;
}
