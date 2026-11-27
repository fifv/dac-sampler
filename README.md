# dac-sampler

STM32U585CIU6 firmware foundation for a PCM1808 audio measurement interface.
The intended path is PCM1808 → MCU → USB CDC → Go forwarding service → browser.
Signal generation and measurement DSP belong in the frontend.

The local host prototype lives in `backend/` (Go serial/WebSocket bridge) and
`frontend/` (browser generator and analyzer). **Use Vite during development**.
With Go 1.26+, Node 22.12+ with npm, and Task installed, start both servers from the
project root:

```bash
npm --prefix frontend ci # First setup only
task dev
```

Then open **http://localhost:5161**, or `http://<this-PC-LAN-IP>:5161` from another
device. Vite provides hot reload; the browser connects directly to the same
hostname on backend port **18787**, without a Vite API proxy. Both servers listen
on all interfaces, and Go accepts all HTTP and WebSocket origins for this trusted-LAN
setup. Use Ctrl+C to stop both servers. When `AudioContext.setSinkId` is unavailable,
the generator and measurements use the browser device's system default output,
without microphone permission. Browsers with routing support retain named-device
selection. Playback always requires a user action; failed named routes never
silently switch to default. Remote browsers play audio on their own device.
Audio output requires pressing Start. PC loopback monitors a named Windows
playback device without MCU hardware and is separate from live CDC input. Select Device in the analyzer to
view samples from the connected ADC.

**Using a different STM32 board or ADC.** The Go bridge and browser build
independently of CubeMX, Zig and the embedded toolchain. Port the capture and
USB firmware to the new board and emit [DSMP v1 packets](docs/protocol.md#porting-a-different-adc).
On the new PC, plug in the board, open the CDC connection details, select
its enumerated serial port and click **Apply**. This records the new board's
USB IDs and serial number when available. The initial automatic USB filter
(`0483:5740`) is only a default for the reference board.

Set `VITE_BACKEND_ORIGIN` in `frontend/.env.local` to override the backend origin
(see `.env.example`). For a production-style local build, `bash tools/run-host.sh`
still serves the built UI directly from Go at port 18787.

The module is seller-confirmed master with fixed clocks; hardware capture measured
48 kHz. The browser decoder reads rate from
each packet rather than assuming the playback clock matches the ADC.

See [host architecture and limits](docs/host-app.md), the
[shared protocol contract](docs/protocol.md), and [backend details](backend/README.md).
The frontend includes a [frequency-response sweep prototype](docs/frequency-response.md)
with live ADC analysis and a magnitude plot relative to 1 kHz.
The **Distortion** tab measures a single sine tone through one playback channel
and the selected ADC input. It reports H2–H10 (within 20 kHz and 45% of the
capture rate), their levels in dBFS/dBc, and harmonic-only THD, not THD+N.
Settings persist. Capture uses 2, 4, or 8 blocks of 65,536 samples after settling;
playback stops on completion, cancellation, missing packets, clipping, route
changes, or hiding the page. Clock-relative sine fits suppress window leakage;
local off-harmonic probes estimate a detection floor. Unresolved harmonics are
labelled explicitly. Power averaging retains noise bias, and these floor
estimates are not calibrated bounds. Results include Windows playback processing,
the DAC, cable, and PCM1808 distortion/noise; they do not isolate the DAC alone.

The workbench puts the live spectrum, waveform, and generator on the left,
with measurement results on the right (below on narrow screens). Drag the
workspace divider in the wide layout to resize it, or use arrow keys (Shift for
fine steps, Alt for coarse steps). Column sizes and the selected measurement tab
persist locally. Graphs retain minimum heights, and the entire live monitor
column scrolls when space is short. Narrow layouts expand all sections and scroll
the whole page, with measurements below the generator. The generator fits its contents.
Select Noise in the generator for White/Pink and Low/High frequency limits
(20–20,000 Hz). These choices persist. White noise has equal power per Hz;
pink noise has equal power per octave. The periodic noise buffer contains only
frequencies in the selected band, below the playback Nyquist limit, and is
normalized to the selected sample peak level. Changing its color or band replaces
the loop with a short audio fade; changing level or mute reuses the current loop.
Generator playback can select Left, Right, or Both (the same signal and level in
each channel). Channel selection persists and changes without restarting the
source. Tones have a logarithmic 20 Hz–20 kHz frequency slider; arrow keys adjust
by 100 Hz, Shift by 1 Hz, and Alt by 500 Hz. Frequency also persists.
Multi-sine adds up to 32 live sine oscillators, each with enable, exact frequency,
logarithmic frequency slider, relative level, and Global/Left/Right/Both routing.
The Phase toggle exposes each tone's starting phase; changing phase replaces
only that oscillator with a short fade. Frequency/level/routing edits keep it running.
Bass, three-band, octave, harmonic, log-spaced, and stereo presets are editable.
Save preset stores a snapshot including master level and global channel; Update
also applies a changed preset name, and Save copy duplicates the selected preset.
Tone edits, preset builder parameters, custom presets, phase visibility, and the
name draft all persist in this browser's preferences. Loading a preset never
starts stopped playback. The displayed headroom is shared linear attenuation
using the sum of amplitudes in the louder channel, so the master is a conservative
peak ceiling, not an RMS target. Relative levels are preserved; no limiter is used.
This live editor is independent of the frequency-response multitone measurement.
The realtime analyzer also offers Left / Right / Both for both graphs. Both
overlays left in blue and right in amber on shared axes, without mixing channels;
waveform auto-fit considers both signals. Hover readouts identify the channel.
Summary metrics are labelled L in Both mode, and mono sources do not invent a
right channel. The analyzer selection persists independently of playback routing.
Click the CDC status in the title bar for connection settings and capture counters.
Connection details stay open automatically while CDC is disconnected or the bridge is offline.
On refresh, the title bar shows Checking connection until the first bridge status
arrives. Details remain collapsed during this initial check unless explicitly
expanded; a reported failure or a one-second timeout reveals them.

Select **PC loopback** in Signal inspection to start monitoring the saved playback
device (initially the Windows default); choose another device if needed. The Windows bridge captures that
endpoint's shared-mode digital mix without changing its volume or routing.
Spectrum, waveform, channel selection and decimations all work on this source.
Switching to Device input or pressing Stop monitoring releases capture. The
chosen device and monitoring state persist across page reloads, including an
explicit Stop monitoring choice. Selecting PC loopback starts monitoring again. If the
bridge/device disconnects during monitoring, the client retries that same device.
FR, separation and distortion measurements still use PCM1808 samples only.

The MCU now runs **SAI slave RX → circular GPDMA → bounded packet ring → USB CDC**.
Hardware streaming, reopening, and forced host backpressure have been tested.
See [firmware details and hardware checks](docs/firmware.md).

## Current baseline

Derived from `../teleop-lora/teleop.ioc` and its Zig infrastructure:

- STM32U585CIU6, UFQFPN48, TrustZone disabled.
- 25 MHz HSE, 160 MHz CPU, instruction cache enabled.
- STM32CubeMX 6.17.0, STM32Cube FW_U5 1.8.0.
- X-CUBE-FREERTOS 1.5.0: FreeRTOS 11.2.0, CMSIS-RTOS2, heap_4 with 64 KiB heap,
  static allocation support and FPU enabled. SysTick drives RTOS; TIM6 drives HAL.
- USART1 at 460800 baud, DMA RX/TX, queued Zig logger with existing host tests.
- CMake/Ninja + ST Arm Clang compiles generated C and links the Zig 0.16.0 object.
  Both sides use the hard-float Cortex-M33 ABI and full-sized C enums.
- LoRa SPI/control pins, IMU UART/power pin and their DMA channels were removed.
- Board pinout checked against the supplied WeActStudio STM32U585Cx CoreBoard
  V3.1 schematic (2024-10-22). The reference application's external power latch
  and power key do not exist on this core board and have been removed.

| Board function | Pins | Baseline behavior |
| --- | --- | --- |
| Debug UART | PA9 TX, PA10 RX | 460800, 8N1; startup messages |
| User LED | PC13 | Active-low output, initially off |
| User key | PA0 | Active-low input with pull-up; no button policy yet |
| SWD | PA13, PA14 | Enabled |
| HSE crystal | PH0, PH1 | 25 MHz, inherited from reference board |

`Core/Src/app_freertos.c` calls Zig `initRtos()` before scheduler startup and
`appMain()` from its 4 KiB default task. The latter logs startup and runs the
capture/packet service; a separate FreeRTOS task services TinyUSB.
PB14/PB15 are unassigned. The old long-press shutdown
and IMU/radio actions are intentionally absent.

The board's USB-C connector routes D- to PA11 and D+ to PA12; its schematic
does not route VBUS to PA9. Account for this when configuring USB VBUS sensing.
PA4-PA7 connect to the optional SPI flash footprint, so prefer other pins for audio.

The user's module exposes only DOUT/BCK/LRCK/3.3/GND. Confirmed audio wiring is
DOUT → PB5 (SAI1_SD_B), BCK → PB3 (SAI1_SCK_B), LRCK → PB6 (SAI1_FS_B),
which preserves USART1 and SWD. The MCU receives all three signals; it generates
no audio clock. SAI receives 24-bit I2S data in two 32-bit slots per frame.
The module's supply circuitry and absolute input scale still need verification.
The bare PCM1808 requires 5 V analog and 3.3 V digital supplies, so the module's
3.3 V-only connector needs explanation before assuming datasheet performance.

## Build and regenerate

Run commands in **Git Bash**. Required on PATH: `zig` 0.16.0, `cmake` 3.22+,
`ninja`, and `starm-clang` (tested with STM32CubeCLT 1.21.0).

```bash
cmake --preset Debug
cmake --build --preset Debug
cmake --preset Release
cmake --build --preset Release
zig build test-logger --summary all
```

Firmware outputs: `build/Debug/dac-sampler.elf` and
`build/Release/dac-sampler.elf`. CMake discovers the toolchain C headers; override
`STARM_LIBC_INCLUDE` during configuration if needed. Standalone `zig build`
produces only `zig-out/zig.o`, with a local default header path overridable using
`-Dlibc-include=...`. `zig build bindings` regenerates the split HAL bindings;
`zig build check` compiles the Zig object without linking a firmware executable.

To regenerate from the IOC with the installed CubeMX and firmware/FreeRTOS packs:

```bash
python tools/generate.py
# Alternative installation:
python tools/generate.py --cubemx-dir 'D:/usr/ST/STM32CubeMX'
```

The helper invokes CubeMX CLI script mode, saves the normalized IOC, and writes
`build/cubemx-generate.log`. `CUBEMX_DIR` can also select the installation.
Application C hooks live inside CubeMX `USER CODE` sections; the helper checks
that they survive regeneration. Keep application logic under `App/Src` and
custom build rules in the top-level `CMakeLists.txt` / `build.zig`. TinyUSB lives
under `Vendor/`, outside directories CubeMX replaces. USB pins are reserved in
the IOC, but the generated HAL PCD initializer is excluded from main: TinyUSB
owns that peripheral. The helper checks for conflicting initialization/IRQs.

Generated HAL, CMSIS and FreeRTOS sources are included, so normal compilation
does not require CubeMX or the neighboring project. Vendor license files are
retained with their components.

Verified on this machine: CLI generation and regeneration with preserved Zig
hooks, Debug and Release linking, and the inherited logger host test (1/1).
CubeMX 6.17.0 still emits metadata diagnostics about `VP_RIF_VS_RIF1` and
`Invalid RefComponent list`; it completes generation despite them. The helper
reports these diagnostics rather than treating generation as a clean validation.
The generated UART/DMA/RTOS code compiles, but that does not replace board testing.

The Debug firmware was flashed and verified on the connected board. This matches
the VS Code SWD task, adding download verification:

```bash
STM32_Programmer_CLI --connect port=swd --download build/Debug/dac-sampler.elf -v -hardRst -rst --start
```

## Shared library and remote playback

FR **Save measurement** writes to the Go backend. The library lives in
`measurements.json` beside the backend connection config (by default
`%APPDATA%/dac-sampler/measurements.json` on Windows). Writes replace the file
atomically; per-record revisions reject conflicting edits. No database service
is needed. Back up this file to keep the shared measurements.

Each browser's **Import browser saves** button copies its previous local FR
library into the shared library. Originals are retained; importing the same
traces again skips duplicates. Names and deletion are shared, including undo
delete. Visible overlays, Current visibility, zoom, and layout stay local.
Other screens refresh the shared list every two seconds. Saving requires the
backend to be reachable; errors retain the current result and entered name.

In **Test signal → Playback device**, explicitly choose the browser tab that
will generate audio and run measurements. Labels include browser, operating
system, and a short tab ID; **Configure** allows a custom name. The selected
tab's named audio output, generator controls, measurement settings, progress,
and latest results appear on every controller that selects it. The selection
is remembered, and an offline selection never falls back to another device.

The device menu pins **This device** first, then online and offline browsers;
each group has stable name/ID ordering across state updates. Offline rows have
a trash action (shown on hover/focus, always visible on touch); keyboard users
can highlight a row and press Delete. Removal updates every connected browser
and never removes measurements. Removing the selected offline entry returns
this controller to **This device**, without starting audio. The backend rejects
removal if the browser has reconnected; a removed browser may rejoin normally.

Playback is attempted directly. Only if the browser rejects audio activation
or leaves the resume attempt suspended does **Enable remote playback** appear
on the host. Tap it locally, then retry; it does not play a test tone. Output
device permission is separate and is still granted locally when needed.
Measurements can start and continue in background tabs while playback and
capture remain healthy. Actual audio interruption, packet loss, capture stalls,
or control-connection loss still stop a run. Browsers/OSes can suspend background
tabs, especially on mobile; this is not an always-on native playback service.
The controller may refresh or disconnect without stopping the host's run.
Device input and PC loopback graph preferences are independent on each screen.

Control uses `/ws/control`, separate from the binary CDC stream. Commands are
acknowledged by the host; measurement runs reserve playback until completion,
stop, or host disconnection. Stop other devices' generators before measuring.
The host stops on control-connection loss, and reconnect never replays start
commands. Latest unsaved results are session state; use Save measurement for
durable FR results. Sweep, multitone, separation, and distortion all run their
existing frontend DSP on the selected host. The backend forwards control/state
and stores FR snapshots; it does not synthesize audio or analyze PCM.

Control changes send immediately without a debounce. The host publishes state
as React commits it, before acknowledging a command; the heartbeat timer is
only a fallback. Unsent slider changes coalesce to their latest values instead
of building a backlog. Options update optimistically and roll back on rejection;
playback remains explicitly Starting/Stopping until the host confirms it.
The routing status line shows the latest command acknowledgement time, including
work performed on the host. LAN traffic is secondary to interaction latency.

Playback device and audio output are grouped above signal settings, with one
gear-labelled **Configure** button spanning both rows. It becomes **Setup output**
when an online device has no usable output selected. A small non-modal popup
anchors above or below that button without dimming or moving the workspace.
It contains only local browser naming, playback clock, and permission/refresh
controls; device identity, output selection, and status remain in the routing
rows. Outside click and Escape dismiss it, preserving unsaved name edits.
Remote settings do not rename this controller or request its permissions.
Configuration never starts playback.

Output access and output selection are separate states. A green **Access allowed**
check and output count confirm successful discovery, even before an output is
chosen. Discovery enumerates devices before releasing its temporary microphone
tracks, and permission-related device changes do not erase the saved output.
No endpoint is chosen automatically when several outputs are available.
When selection is required, the output selector uses an amber attention cue and
“Select output to continue.” Measurement actions become **Choose output** and
open that selector directly. Selecting a usable endpoint removes the cue without
changing the routing panel's height.

Measurement,
routing, and library messages occupy fixed-height rows; click a message to read
its full text in an overlay. Cancellation is informational, and errors do not
insert extra paragraphs above the graphs.

## Next measurement work

1. Confirm the module's analog circuitry, full-scale input voltage, and physical
   channel mapping. The current PC-headphone cable maps PC left to capture
   channel 2 and PC right to channel 1; firmware preserves raw slot order.
2. Verify absolute scale and I2S alignment with known analog voltage/module mode
   information. Low-level tone detection alone cannot establish ADC calibration.
3. Add frontend transfer-function/frequency-response analysis, preferably using
   one simultaneous ADC channel as reference and the other as DUT output. Handle
   independent playback/capture clocks, drift, settling, and clipping explicitly.
4. Test physical cable unplug/replug and clock removal/recovery. Software serial
   reopen and reflashing/reset recovery already work, but do not replace these tests.
