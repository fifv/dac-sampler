interface CaptureStatus { sessionId: number; state: string }

/** droppedBytes is bridge-wide delivery loss, not loss in this browser's stream.
 * This connection is reset on its own close or a real CDC session transition. */
export function captureSessionChanged(previous: CaptureStatus | null, next: CaptureStatus): boolean {
  return !previous || next.sessionId !== previous.sessionId ||
    (previous.state === 'connected' && next.state !== 'connected');
}
