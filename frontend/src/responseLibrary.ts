import type { ResponseRow } from './ResponsePanel';

export const RESPONSE_LIBRARY_KEY = 'dac-sampler.response-library.v1';
export const traceColors = ['#7eb9f2', '#edb86c', '#c69af5', '#ef8ca8', '#c1d979', '#6dd6de'];
export interface SavedResponse {
  revision?: number;
  id: string; name: string; color: string; visible: boolean; savedAt: string;
  rows: ResponseRow[]; startHz: number; endHz: number;
  recorded: string; detail: string; phase: string; progress: number; total: number;
}
export interface ResponseLibrary { traces: SavedResponse[]; showCurrent: boolean }
export const emptyLibrary = (): ResponseLibrary => ({ traces: [], showCurrent: true });

type IdSource = { randomUUID?: () => string; getRandomValues?: (array: Uint8Array<ArrayBuffer>) => Uint8Array };
let idSequence = 0;
/** Local record keys, not security tokens. randomUUID is absent on HTTP LAN
 * origins; getRandomValues can still be used there. Never rely on UA detection. */
export function responseId(existing: readonly string[], source: IdSource | undefined = globalThis.crypto): string {
  let base: string | undefined;
  try { if (typeof source?.randomUUID === 'function') base = source.randomUUID(); } catch { /* Try the available fallback. */ }
  if (!base) {
    try {
      if (typeof source?.getRandomValues === 'function') {
        const bytes = source.getRandomValues(new Uint8Array(16));
        base = `trace-${Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('')}`;
      }
    } catch { /* Local-only identity also works without Web Crypto. */ }
  }
  base ||= `trace-${Date.now().toString(36)}-${(idSequence++).toString(36)}`;
  const ids = new Set(existing);
  let id = base;
  for (let suffix = 1; ids.has(id); suffix++) id = `${base}-${suffix}`;
  return id;
}

export function decodeResponseLibrary(raw: string | null): ResponseLibrary {
  if (!raw) return emptyLibrary();
  const value = JSON.parse(raw);
  if (!value || !Array.isArray(value.traces) || typeof value.showCurrent !== 'boolean') throw new Error('Invalid measurement library');
  const ids = new Set<string>();
  for (const trace of value.traces) {
    if (!trace || typeof trace.id !== 'string' || ids.has(trace.id)
      || typeof trace.name !== 'string' || !/^#[0-9a-f]{6}$/i.test(trace.color)
      || typeof trace.visible !== 'boolean' || typeof trace.savedAt !== 'string'
      || !Number.isFinite(Date.parse(trace.savedAt)) || !Array.isArray(trace.rows)
      || !Number.isFinite(trace.startHz) || !Number.isFinite(trace.endHz) || trace.startHz <= 0 || trace.endHz <= trace.startHz
      || !['recorded', 'detail', 'phase'].every(key => typeof trace[key] === 'string')
      || !Number.isFinite(trace.progress) || !Number.isFinite(trace.total)
      || !trace.rows.length || trace.rows.some((row: ResponseRow) => !row || !Number.isFinite(row.frequencyHz) || row.frequencyHz <= 0
        || (row.responseDb !== null && !Number.isFinite(row.levelDbFS))
        || (row.levelDbFS !== null && !Number.isFinite(row.levelDbFS))
        || (row.responseDb !== null && !Number.isFinite(row.responseDb))
        || (row.connectToPrevious !== undefined && typeof row.connectToPrevious !== 'boolean')))
      throw new Error('Invalid saved measurement');
    ids.add(trace.id);
  }
  return value as ResponseLibrary;
}

export function snapshotResponse(input: Omit<SavedResponse, 'rows' | 'visible'> & { rows: ResponseRow[] }): SavedResponse {
  return { ...input, visible: true, rows: input.rows.map(row => ({ ...row })) };
}
