import { useCallback, useEffect, useRef, useState } from "react";
import { bridgeUrls } from './bridgeUrls';
import { captureSessionChanged } from './bridgeSession';

const urls = bridgeUrls(location.origin, import.meta.env.DEV, import.meta.env.VITE_BACKEND_ORIGIN);

export interface Port {
  path: string;
  vid: string;
  pid: string;
  serialNumber: string;
  product: string;
  isUSB: boolean;
}
export interface BridgeConfig {
  autoConnect: boolean;
  port: string;
  vid: string;
  pid: string;
  serialNumber: string;
  baudRate: number;
}
export interface BridgeStatus {
  type: "status";
  state: "disconnected" | "scanning" | "connecting" | "connected" | "error";
  port: string;
  message: string;
  sessionId: number;
  bytesReceived: number;
  droppedBytes: number;
  clients: number;
}
const initialStatus: BridgeStatus = {
  type: "status",
  state: "disconnected",
  port: "",
  message: "Connecting to local bridge…",
  sessionId: 0,
  bytesReceived: 0,
  droppedBytes: 0,
  clients: 0,
};
export const defaultConfig: BridgeConfig = {
  autoConnect: true,
  port: "",
  vid: "0483",
  pid: "5740",
  serialNumber: "",
  baudRate: 115200,
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(urls.api(path), {
    ...init,
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(body.slice(0, 180) || `Bridge returned ${response.status}`);
  }
  return response.json() as Promise<T>;
}

export function useBridge(
  onChunk: (chunk: Uint8Array) => void,
  onReset: (reason?: string) => void,
) {
  const [status, setStatus] = useState(initialStatus);
  const [online, setOnline] = useState(false);
  const [checking, setChecking] = useState(true);
  const [ports, setPorts] = useState<Port[]>([]);
  const [config, setConfig] = useState<BridgeConfig>(defaultConfig);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const callback = useRef({ onChunk, onReset });
  callback.current = { onChunk, onReset };
  const configLoaded = useRef(false);
  // Only the initial mount has a grace period. Real disconnects and subsequent
  // reconnect attempts must remain visible immediately.
  useEffect(() => {
    const timer = setTimeout(() => setChecking(false), 1000);
    return () => clearTimeout(timer);
  }, []);
  const refresh = useCallback(async () => {
    try {
      const result = await request<{ ports: Port[] }>("/api/ports");
      setPorts(result.ports ?? []);
      setError("");
      if (!configLoaded.current) {
        const value = await request<BridgeConfig>("/api/config");
        configLoaded.current = true;
        setConfig(value);
        setLoaded(true);
      }
    } catch (e) {
      setChecking(false);
      setError(e instanceof Error ? e.message : "Bridge unavailable");
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout>;
    let attempt = 0;
    let previous: BridgeStatus | null = null;
    const connect = () => {
      if (disposed) return;
      callback.current.onReset();
      socket = new WebSocket(urls.socket);
      socket.binaryType = "arraybuffer";
      socket.onopen = () => {
        if (disposed) return;
        attempt = 0;
        setOnline(true);
        setError("");
        void refresh();
      };
      socket.onmessage = (event) => {
        if (disposed) return;
        if (event.data instanceof ArrayBuffer) {
          callback.current.onChunk(new Uint8Array(event.data));
          return;
        }
        try {
          const next = JSON.parse(event.data) as BridgeStatus;
          if (next.type !== "status") return;
          if (captureSessionChanged(previous, next))
            callback.current.onReset();
          previous = next;
          setStatus(next);
          setChecking(false);
        } catch {
          setChecking(false);
          setError("Invalid bridge status message");
        }
      };
      socket.onerror = () => socket?.close();
      socket.onclose = (event) => {
        if (disposed) return;
        setChecking(false);
        setOnline(false);
        const reason = event.code === 1013
          ? 'This browser could not keep up with the capture stream. Reconnecting; measurement stopped.'
          : 'Browser streaming connection lost. Reconnecting; measurement stopped.';
        callback.current.onReset(reason);
        previous = null;
        setStatus((s) => ({
          ...s,
          state: "disconnected",
          port: "",
          message: reason,
        }));
        timer = setTimeout(connect, Math.min(500 * 2 ** attempt++, 8000));
      };
    };
    connect();
    void refresh();
    const polling = setInterval(() => {
      void refresh();
    }, 3000);
    return () => {
      disposed = true;
      clearTimeout(timer);
      clearInterval(polling);
      socket?.close();
    };
  }, [refresh, retry]);

  const saveConfig = async (value: BridgeConfig) => {
    try {
      const next = await request<BridgeConfig>("/api/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(value),
      });
      setConfig(next);
      setError("");
      return true;
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not save connection settings",
      );
      return false;
    }
  };
  return {
    status,
    online,
    checking,
    ports,
    config,
    loaded,
    error,
    refresh,
    saveConfig,
    reconnect: () => setRetry((n) => n + 1),
  };
}
