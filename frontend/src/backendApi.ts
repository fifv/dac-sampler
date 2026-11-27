import { bridgeUrls } from './bridgeUrls';
export const backendUrls = bridgeUrls(location.origin, import.meta.env.DEV, import.meta.env.VITE_BACKEND_ORIGIN);
export async function backendRequest<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(backendUrls.api(path), {
    method, headers: body === undefined ? undefined : {'Content-Type':'application/json'},
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || `Backend returned ${response.status}`);
  return value as T;
}
