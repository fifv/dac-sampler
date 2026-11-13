# PCM1808 capture firmware

## Hardware and ownership

WeActStudio STM32U585CIU6, 25 MHz HSE, 160 MHz core; FreeRTOS/CMSIS-RTOS2
and the Zig UART logger remain in place. CubeMX configures the board, SAI, and
UART. `App/Src/main.zig` starts the application. HAL-facing acquisition and
TinyUSB integration live in `App/Src/capture.c` and `sampler.c`.

| Signal | MCU pin | Direction |
| --- | --- | --- |
| PCM1808 DOUT | PB5 / SAI1_SD_B | Input |
| PCM1808 BCK | PB3 / SAI1_SCK_B | Input |
| PCM1808 LRCK | PB6 / SAI1_FS_B | Input |
| USB D− / D+ | PA11 / PA12 | USB device |
| UART log TX / RX | PA9 / PA10 | 460800 baud |

The seller's module is master and supplies fixed clocks. No MCLK is generated.
SAI block B uses asynchronous slave RX, rising-edge sampling, MSB first, 24 data
bits, two 32-bit slots, active-low channel identification, and a one-bit I2S delay.
The SAI kernel uses HSI16; incoming BCK/LRCK determine the actual sample rate.

USB uses unmodified TinyUSB 0.20.0 from `Vendor/tinyusb`, with a dedicated 4 KiB
FreeRTOS task. HSI48 supplies USB, trimmed by CRS against USB SOF. VDDUSB is
enabled; VBUS sensing is disabled because PA9 is the UART pin on this board.
Descriptors are prototype VID:PID `0483:5740`, product `PCM1808 Sampler`, with a
stable serial number derived from the MCU's 96-bit UID. Windows enumerated COM9.
The CDC baud field does not control ADC timing.

The IOC records USB ownership of PA11/PA12. CubeMX's generated HAL PCD init is
excluded from `main`; do not enable it alongside TinyUSB. USB, SAI, and DMA2
IRQ handlers are application-owned. GPDMA channels 0/1 remain UART-owned;
channel 2 belongs to capture. `tools/generate.py` guards those boundaries.

## Data path and loss handling

One circular GPDMA linked-list node fills a 4 KiB buffer. Half/full interrupts
complete 256 stereo frames each. The ISR packs the low 24 bits of each SAI DR
word into an independent 16-packet SPSC ring and publishes it with release/acquire
ordering. Thus the consumer never holds memory DMA is overwriting. This bounded
copy is the only sample transformation on the MCU; there is no audio DSP.

Each packet is the 32-byte DSMP v1 header plus 1,536 payload bytes. At 48 kHz the
wire stream is 294,000 bytes/s including headers. TinyUSB has an 8 KiB TX FIFO.
The consumer handles partial writes without interleaving packets. Acquisition
never waits for USB; a full packet ring drops the new block and increments the
cumulative overrun count. Sequence and sample indices advance even for discarded
blocks. DTR gates streaming; reconnect clears pending output and starts from a
fresh complete packet. There are no CDC commands or textual logs on this stream.

DMA callback intervals are measured against the 160 MHz DWT cycle counter over
about one second. Rates within 1% of a standard audio rate are reported as that
nominal rate; other supported rates are rounded to integer Hz. No packets are
published until a rate is established. This is a nominal-rate identification,
not a calibrated oscillator/drift measurement. `capture_diagnostics` retains
the measured milli-Hz value, blocks, overruns, SAI errors, restarts, and USB
sessions for inspection through SWD.

SAI/DMA errors and a 250 ms capture timeout trigger recovery, reset rate
measurement, and increment the discontinuity counter. The sample index cannot
count unknown physical frames lost while capture is stopped; the changed overrun
counter tells the frontend to discard analysis history. Physical clock-loss
recovery has not yet been exercised on this board.

## Hardware checks on 2026-11-09

- CubeProgrammer SWD download and verification passed, using the VS Code task's
  reset/start sequence. The latest Debug image is left running on the board.
- CDC enumerated as COM9 and the existing Go bridge selected it automatically.
  Flash/reset and explicit serial close/reopen produced new connected sessions.
- A 60-second end-to-end WebSocket probe received 2,787,328 stereo frames after
  startup/reconnect, all at nominal 48 kHz, with zero sequence/index gaps, zero
  resynchronization bytes, zero MCU overruns, and zero backend dropped bytes.
- A three-second intentional pause in direct serial reads filled the bounded
  buffers. The resulting gap was accompanied by 534 counted dropped blocks;
  complete packets resumed and the bridge reconnected after its settings were
  restored. This was a separate test; its counters reset on the final flash.
- A short shared-mode WASAPI test sent −30 dBFS peak tones only to
  `Headphones (2- Realtek(R) Audio)`. The system default remained
  `Speakers (2- JC USB Audio 2.0)`. Playback has stopped.
- Left-only 1 kHz appeared on capture channel 2; right-only 1.5 kHz appeared on
  capture channel 1. Both appeared simultaneously during the stereo stage, with
  no clipping or packet gaps. This records the present cable/module mapping;
  firmware does not silently swap channels. Absolute analog voltage/gain and
  format straps remain unverified.
- Debug: 84,840 bytes flash / 168,008 bytes RAM. Release: 47,624 bytes flash /
  166,832 bytes RAM. Logger host test passed. Both build configurations link.
- Browser-control access initially timed out. After a Codex restart, the Vite
  UI and a complete browser-driven 32-point sweep were verified; see
  `frequency-response.md`.

## Repeatable checks

With the local bridge running, the first command only observes samples. The
second briefly releases the bridge's serial port and forces real backpressure.
The third emits an eight-second diagnostic on the exact named WASAPI endpoint;
use it only after connecting that output to the ADC. It never falls back to the
default device and does not change system volume or output settings.

```bash
node tools/check-stream.mjs 60
uv run --with pyserial python tools/check-cdc.py
uv run --with numpy --with sounddevice --with websocket-client python tools/check-tone.py --output 'Headphones (2- Realtek(R) Audio)'
```

The diagnostic scripts' FFT calculations are offline verification aids. The Go
application remains an opaque forwarding layer; product DSP stays in the browser.
The stream probe also runs the actual frontend TypeScript decoder and FFT code
under Node 22.18+ to verify that incoming hardware packets reach usable samples.
