import type { ResponseRow } from './ResponsePanel';

export const RESPONSE_LIBRARY_KEY = 'dac-sampler.response-library.v1';
export const traceColors = ['#7eb9f2', '#edb86c', '#c69af5', '#ef8ca8', '#c1d979', '#6dd6de'];
export interface SavedResponse {
  id: string; name: string; color: string; visible: boolean; savedAt: string;
  rows: ResponseRow[]; startHz: number; endHz: number;
  recorded: string; detail: string; phase: string; progress: number; total: number;
}
export interface ResponseLibrary { traces: SavedResponse[]; showCurrent: boolean }
export const emptyLibrary = (): ResponseLibrary => ({ traces: [], showCurrent: true });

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
