# Local audio workbench

The host app is a prototype for PCM1808 capture and DAC/amp analysis. The browser
does the audio work; the Go process manages the serial connection and forwards
bytes. MCU streaming is implemented and hardware-checked; see `firmware.md`.

## Responsibilities

- `backend/`: enumerate serial ports, identify the selected device, reopen it
  after unplug/replug, expose connection state, and relay bytes over WebSocket.
  It also enumerates Windows playback endpoints and forwards WASAPI loopback
  samples as float32. It does not calculate audio metrics or resample audio.
- `frontend/`: reconnect to the bridge, decode sample packets, retain a bounded
  analysis window, draw waveform/spectrum, calculate digital levels, and generate
  audio through a named output endpoint, or system default when routing is unavailable.
- `docs/protocol.md`: shared byte-format and HTTP/WebSocket contract, implemented
  by the current MCU. Protocol changes must update both ends together.

## First-use behavior

For development, run `go run .` under `backend/` and `npm run dev` under
`frontend/` in separate Git Bash terminals (run `npm ci` once). Open
http://localhost:5161 (or this PC's LAN address) for Vite hot reload. Requests go
directly to the page's hostname on port 18787; Vite has no API proxy.
Go listens on all interfaces and accepts all origins, including JSON PUT preflights.
`VITE_BACKEND_ORIGIN` in `frontend/.env.local` can override the backend origin.

Requirements: Go 1.26+ and a Node version supported by Vite 8 (tested with Node 25).
For a built local preview only, `bash tools/run-host.sh` installs locked dependencies,
builds the frontend, and serves it from Go at http://127.0.0.1:18787. Production
builds default to same-origin API/WebSocket requests unless explicitly overridden.

Start the local bridge and open its web page. Missing hardware is a normal state:
the UI remains usable and reports that it is waiting for a device. The initial
0483:5740 USB filter matches the current MCU and remains editable.
A CDC COM port can be selected explicitly. Discovery never
silently picks one of several equally matching devices.

The browser reconnects to the Go bridge independently of Go reconnecting to the
serial device. A new device session, skipped bytes, or a WebSocket restart clears
partial packets and analysis history. A connected COM port alone does not mean
valid samples are arriving. The analyzer waits for complete supported packets.

PC loopback replaces the synthetic Demo input. Choose a named Windows playback
endpoint to inspect its digital mix; selecting PC loopback starts monitoring automatically. This is a
read-only WASAPI shared-mode capture; it does not change playback routing or
volume, use a microphone, or measure the analog DAC/ADC path. Stereo plots use
the first two channels (mono exposes only Left). ADC measurement runners never
receive loopback packets. The source, device choice, and running/stopped state
persist across refreshes. Switching back to Device input stops capture; selecting
PC loopback starts it again, even after an explicit Stop monitoring action.
An active session reconnects only to the same endpoint ID after interruptions.
Audio playback always requires an explicit Start action and never resumes just
because a page was refreshed. Start at a modest output level and use Stop/Mute
before changing physical connections.

Routing capability is detected from `AudioContext.prototype.setSinkId`, without
browser/OS sniffing. When supported, the generator requires a named output;
default/communications aliases are excluded, and Start verifies the endpoint
before creating a sound source. Missing endpoints or failed routing remain errors.
When routing is unavailable, generator and measurement playback use system default
on the browser device, without discovery or microphone permission. The OS controls
that route. The saved named endpoint is retained for browsers with routing support.
Playback never resumes automatically.

If device names are hidden, use Choose output where the browser supports it, or
Allow device discovery. The latter explicitly requests browser microphone
permission only to reveal device names; temporary tracks are immediately stopped
and nothing is recorded. Device/route changes stop playback. Removal handling
depends on browser event delivery, so it is not an OS-level isolation guarantee.

## Preferences and interaction

Browser settings are stored locally per browser origin. Connection selection is
stored by the Go bridge and shared by clients using that bridge. Transient run
state, such as active playback and live sample history, is not restored.

The interface prioritizes the plots, compact controls, full available width,
consistent muted-blue focus borders, SVG icons, and immediate state feedback.
UI labels are not selectable; input and intentionally copyable content are.
No UI transitions or animations are used. Audio gain ramps, where present, only
prevent waveform discontinuities/clicks and are not visual animation.

## Live spectrum and waveform controls

The spectrum's **Decimations** option offers 0–5 stages (default 3). Each stage
low-pass filters and downsamples by two, then runs the selected FFT length on
that longer span of audio. The plot combines fine bass bands with the original
high-frequency band; it retains the full input Nyquist range. Zero uses the
original single FFT. This follows the multiresolution approach described by
[Spectroid's author](https://groups.google.com/g/spectroid/c/Jdpp8gYe1AQ).

At 48 kHz and FFT 4096, zero stages gives 11.72 Hz/bin and an 85 ms window;
three gives 1.46 Hz/bin and a 683 ms bass window; five gives 0.37 Hz/bin and a
2.73 s bass window. The caption reports the finest currently ready band. Higher
bands remain available while bass history fills. Capture gaps, reconnects and
rate changes clear filter history. More stages improve bass frequency detail
at the cost of slower bass response, plus a small filter delay. Bin spacing is
not the same as the minimum separation resolvable with a Hann window. Broadband
noise floors can step at band boundaries because the bin bandwidth changes.

Waveform **Vertical** defaults to Auto-fit. Fixed magnifications from 1× to
1000× are also available; 1× displays ±1 full scale. The vertical axis always
labels the original sample amplitude. **Time span** controls horizontal zoom.
These controls only change the display, not recorded levels or playback volume.
Both vertical zoom and decimation count persist across refreshes. The FR sweep
keeps its separate capture windows and sinusoid fitting method.

## Limits

RMS, peak and spectrum levels are digital full-scale measurements. The frequency
response panel offers stepped sine and multitone measurements normalized to 1 kHz; see
`frequency-response.md`. No voltage, frequency-response calibration, THD+N,
or cross-device phase accuracy is implied.
The browser's playback rate and the module's fixed acquisition clock can differ.
The module measures nominal 48 kHz; its format straps, analog full-scale voltage,
and supply arrangement still need verification. No MCU commands or serial writes are needed for this
initial passive receiver.

The server is intended for local loopback use. A future LAN/shared deployment
needs an explicit authentication and access design; do not expose this serial
bridge to the Internet.

## Verification

```bash
cd backend
go test ./...
go vet ./...
cd ../frontend
npm test
npm run build
```

Backend tests exercise a fake serial device to verify unplug/replug, byte
forwarding, selection, backpressure and settings. They do not establish physical
USB reliability. Frontend tests verify packet fragmentation, signed PCM values,
discontinuities, bounded buffers, known FFT/level results and audio lifecycle.
An HTTP/WebSocket smoke check verified the built page/assets, discovery API,
configuration round trip and status heartbeat through the running Go server.

Browser control initially failed, then recovered after a Codex restart. The
Vite app's live capture and a complete 32-point Web Audio frequency-response
sweep through Realtek headphones were verified in the browser; playback stopped
on completion. See `frequency-response.md` for details. Go's race detector could
not run with the installed Windows C toolchain; normal tests, vet and builds pass.
