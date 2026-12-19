import { mount, sitePath } from './paths';
import type { ResourceMetric } from './domain';

export type Route = { type: 'nodes' } | { type: 'detail'; uuid: string; metric?: ResourceMetric };

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function parsePath(pathname: string): Route | null {
  const normalized = pathname || '/';
  const match = normalized.match(/^\/nodes(?:\/([^/?#]+))?\/?$/);
  if (!match) {
    return normalized === '/' ? { type: 'nodes' } : null;
  }
  return match[1]
    ? { type: 'detail', uuid: decodeSegment(match[1]) }
    : { type: 'nodes' };
}

function parseHash(hash: string): Route | null {
  if (!hash.startsWith('#')) {
    return null;
  }
  return parsePath(hash.slice(1) || '/');
}

export function parseRoute(pathname: string, hash = '', search = ''): Route {
  const hashRoute = parseHash(hash);
  if ((pathname === '' || pathname === '/') && hashRoute) {
    return hashRoute;
  }
  const route = parsePath(pathname) ?? hashRoute ?? { type: 'nodes' };
  const metric = new URLSearchParams(search).get('metric');
  return route.type === 'detail' && (metric === 'cpu' || metric === 'mem' || metric === 'network') ? { ...route, metric } : route;
}

export function routePath(route: Route): string {
  return sitePath(route.type === 'nodes' ? '/' : `/nodes/${encodeURIComponent(route.uuid)}${route.metric ? `?metric=${route.metric}` : ''}`);
}

export function legacyRoutePath(hash: string): string | null {
  if (!hash.startsWith('#')) {
    return null;
  }
  const route = parseHash(hash);
  return route ? routePath(route) : null;
}

export function currentRoute(): Route {
  return parseRoute(window.location.pathname.slice(mount.length), window.location.hash, window.location.search);
}

export function navigate(route: Route): void {
  window.history.pushState(null, '', routePath(route));
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export function routeKey(route: Route): string {
  return route.type === 'nodes' ? 'nodes' : `detail:${route.uuid}:${route.metric ?? 'latency'}`;
}
