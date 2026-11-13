/** Vite development talks directly to Go; built deployments default to same origin. */
export function bridgeUrls(pageOrigin: string, development: boolean, configuredOrigin?: string) {
  const devOrigin = new URL(pageOrigin);
  devOrigin.port = '18787';
  const base = new URL(configuredOrigin || (development ? devOrigin.origin : pageOrigin));
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password ||
      base.pathname !== '/' || base.search || base.hash) {
    throw new Error('VITE_BACKEND_ORIGIN must be an HTTP(S) origin without a path or credentials');
  }
  const socket = new URL('/ws', base);
  socket.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  return { api: (path: string) => new URL(path, base).href, socket: socket.href };
}
