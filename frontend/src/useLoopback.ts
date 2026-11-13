import { useCallback, useEffect, useRef, useState } from 'react';
import { bridgeUrls } from './bridgeUrls';
import { LoopbackStream } from './loopbackStream';

export interface LoopbackDevice { id: string; name: string; default: boolean }
const urls = bridgeUrls(location.origin, import.meta.env.DEV, import.meta.env.VITE_BACKEND_ORIGIN);

export function useLoopback(enabled: boolean, deviceId: string, decimations: number, monitoring: boolean) {
  const stream = useRef<LoopbackStream>(null!);
  if (!stream.current) stream.current = new LoopbackStream(decimations);
  const [devices, setDevices] = useState<LoopbackDevice[]>([]);
  const [deviceError, setDeviceError] = useState('');
  const [error, setError] = useState('');
  const [phase, setPhase] = useState('Stopped');
  const running = enabled && monitoring;
  const [loading, setLoading] = useState(false);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const response = await fetch(urls.api('/api/loopback/devices'), { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error(response.status === 404 ? 'Restart the Go bridge to enable PC loopback.' : 'PC loopback requires the Windows bridge and an available playback device.');
      const data = await response.json() as { devices: LoopbackDevice[] };
      if (!Array.isArray(data.devices)) throw new Error('Invalid loopback device list');
      if (!signal?.aborted) { setDevices(data.devices); setDeviceError(''); }
    } catch (e) { if (!signal?.aborted) setDeviceError(e instanceof Error ? e.message : 'Could not list PC outputs'); }
    finally { if (!signal?.aborted) setLoading(false); }
  }, []);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [enabled, refresh]);
  useEffect(() => { stream.current.configure(decimations); }, [decimations]);
  useEffect(() => {
    stream.current.clear();
    setError('');
    if (!enabled || !running || !deviceId) { setPhase('Stopped'); return; }
    let disposed = false, socket: WebSocket | null = null, timer: ReturnType<typeof setTimeout> | undefined;
    let lastPacket = 0, attempt = 0, serverError = '';
    const connect = () => {
      if (disposed) return;
      stream.current.clear(); setPhase(attempt ? 'Reconnecting' : 'Connecting');
      const url = new URL('/ws/loopback', urls.socket); url.searchParams.set('device', deviceId);
      const current = new WebSocket(url); socket = current; current.binaryType = 'arraybuffer';
      lastPacket = performance.now(); serverError = '';
      current.onmessage = event => {
        if (disposed || current !== socket) return;
        try {
          if (event.data instanceof ArrayBuffer) {
            stream.current.push(event.data); lastPacket = performance.now(); attempt = 0;
            setPhase('Monitoring'); setError('');
          } else {
            const message = JSON.parse(event.data) as { error?: string };
            if (message.error) { serverError = message.error; setError(message.error); }
          }
        } catch (e) { serverError = e instanceof Error ? e.message : 'Loopback stream failed'; setError(serverError); current.close(); }
      };
      current.onerror = () => current.close();
      current.onclose = () => {
        if (disposed || current !== socket) return;
        stream.current.clear(); setPhase('Reconnecting');
        setError(serverError || 'Loopback disconnected. Retrying the same output; no default-device fallback.');
        timer = setTimeout(connect, Math.min(500 * 2 ** attempt++, 8000));
      };
    };
    connect();
    const watchdog = setInterval(() => { if (socket && socket.readyState < WebSocket.CLOSING && performance.now() - lastPacket > 5000) socket.close(); }, 1000);
    return () => { disposed = true; clearTimeout(timer); clearInterval(watchdog); socket?.close(); stream.current.clear(); };
  }, [enabled, running, deviceId]);
  return { stream: stream.current, devices, error: deviceError || error, phase, running, loading,
    refresh: () => void refresh() };
}
