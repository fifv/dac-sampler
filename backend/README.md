# Local CDC bridge

The bridge only discovers/opens serial devices and forwards their raw bytes to
WebSocket clients. It does not decode audio packets or perform DSP.

From Git Bash, with Go 1.26+ installed:

```bash
cd backend
go run .
```

Use `npm run dev` in `frontend/` during development and open
http://localhost:5161 (or the PC's LAN hostname/IP). Vite calls Go directly across origins for HTTP and WebSocket
traffic; there is no proxy. The backend supports CORS and JSON PUT preflight
for all origins. Build `frontend/dist` only for a static preview at
http://127.0.0.1:18787. Override paths/listen address when needed:

```bash
go run . --addr 127.0.0.1:18787 --frontend-dir ../frontend/dist --config ../build/bridge-config.json
go test ./...
go vet ./...
go build -o ../build/dac-sampler-bridge.exe .
```

Settings default to the OS user config directory under `dac-sampler/config.json`
and survive restarts. The frontend can change them through `/api/config`.
The default USB filter is VID `0483`, PID `5740`, matching the prototype MCU
firmware's CDC descriptors. Its serial number derives from the MCU UID. Automatic
selection opens only one matching USB serial port; ambiguous matches require a
selection. Selecting a USB serial number allows recovery when its COM path changes.
Disable automatic connection to release the serial device. Opening sets 8N1 and
the configured baud rate (usually advisory for native USB CDC).

No device is needed to run the bridge. Missing/unplugged/busy ports are reported
to the UI and retried with 0.5–5 second backoff. Each connection has a new session
ID. A browser resets its partial decoder on its own disconnect/reconnect or a CDC
session change. The dropped-byte counter is aggregate across clients and does not
reset other browsers. Per-browser queues hold up to 256 raw-read events; outgoing
bytes are batched up to 16 KiB or 20 ms to reduce browser/Wi-Fi overhead. Slow
consumers are closed and dropped bytes counted rather than stalling CDC. The backend
retains no recording. See `../docs/protocol.md` for the shared wire/API contract.

The server defaults to `:18787` (all interfaces) and accepts all HTTP/WS origins
for use on a trusted LAN. `--addr` can override the listen address, including
`127.0.0.1:18787` for local-only use. It provides no endpoint to write arbitrary
commands to the device.

## Windows PC loopback

The 64-bit Windows bridge also supports read-only WASAPI loopback, following the
same capture pattern as `go-playground/try-loopback/main.go`. No additional runtime
or driver is required. COM capture stays on one OS thread; cancellation closes
the stream and releases its resources. The generator and Windows default output
are not modified. Other operating systems report an unsupported-platform error.

- `GET /api/loopback/devices` returns active render endpoints as
  `{ "devices": [{ "id": "...", "name": "...", "default": true }] }`.
- `GET /ws/loopback?device=<encoded endpoint ID>` captures only that named
  endpoint, with the same local origin policy as `/ws`. Closing the socket stops
  capture. Slow consumers are disconnected; the capture queue is bounded.
- Text messages contain `{ "error": "..." }` before a capture failure closes
  the socket. The frontend retries the same ID, never a different default output.
- Binary messages contain a 20-byte little-endian `LOP1` header followed by
  interleaved float32 samples: magic at 0, uint32 rate at 4, uint16 channel count
  at 8, uint16 flags at 10 (bit 0 discontinuity, bit 1 silence), uint32 frames
  at 12, uint32 wrapping sequence at 16. One packet is one WebSocket message.
  Capture supports 1–8 channels, PCM16/24/32 and float32 native mix formats,
  forwarded as float32 without resampling or DSP. This is separate from DSMP.

Idle endpoints may deliver no WASAPI buffers. After 100 ms without data, the
bridge sends silence packets; transitions clear frontend history. Shared-mode
loopback may not include exclusive-mode or protected audio. The digital mix
does not include analog DAC/headphone behavior. No audio is recorded to disk.

Run unit checks with `go test ./...`. To opt into a two-second live capture check
of the current default output, run
`DAC_SAMPLER_LOOPBACK_SMOKE=1 go test -run TestLoopbackHardwareSmoke -v` in Git Bash.
