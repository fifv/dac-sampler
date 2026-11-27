# Prototype transport contract (v1)

Status: implemented by the MCU and host. The PCM1808 module is seller-confirmed
master with fixed clocks; hardware capture measures nominal 48 kHz. Firmware
uses I2S 24-bit reception in 32-bit slots. Absolute scale/format straps remain
unverified. Never label demo data as device data.

## Local bridge

Go listens on all interfaces at port 18787 by default and serves frontend/dist when built.
Vite serves the UI on all interfaces at port 5161 and calls the page's hostname
on backend port 18787 directly, without a proxy. API CORS/preflight and both
WebSocket endpoints accept all origins for the trusted-LAN setup.

- GET /api/ports -> {ports:[{path,vid,pid,serialNumber,product,isUSB}]}
- GET /api/config -> config object below.
- PUT /api/config accepts the complete config and persists it locally.
- GET /api/status -> status object below.
- GET /ws opens WebSocket. Server sends status JSON on connect/change and
  periodically; binary messages contain opaque serial byte chunks, NOT packets.
- No browser-to-device command writes in this milestone.

Config: {autoConnect:boolean,port:string,vid:string,pid:string,serialNumber:string,baudRate:number}.
Defaults: autoConnect=true, port="", vid="0483", pid="5740", serialNumber="",
baudRate=115200. VID/PID match the current prototype firmware descriptors.
The device serial derives from the MCU UID. Empty filter fields match any value. With no
explicit port, only USB serial ports matching filters are eligible; connect only
if exactly one matches. Multiple matches require selection. Explicit port takes
precedence; selecting an identified USB serial number allows path changes after
replug. No device is required for server startup. Config survives server restart.

Status: {type:"status",state:"disconnected"|"scanning"|"connecting"|"connected"|"error",
port:string,message:string,sessionId:number,bytesReceived:number,droppedBytes:number,
clients:number}. Counters describe backend runtime; sessionId increases on each
successful serial open. Any browser connection restart, disconnect or session
change invalidates the browser's partial packet and analysis history.
`droppedBytes` aggregates delivery loss across all browsers; a change must not
invalidate a healthy browser's capture. A slow consumer is disconnected and resets
its own history on reconnect. Each client has a bounded 256-event queue. Raw bytes
are coalesced into WebSocket frames of up to 16 KiB with a 20 ms flush timer;
session/status boundaries flush pending bytes first. This adds no DSP or resampling.
Reconnect uses bounded backoff and regular re-enumeration, without busy loops.

## MCU sample packets / frontend decoder

Little endian, 32-byte header followed by interleaved signed PCM payload.
All integers unsigned except samples. One frame is one sample per channel.

| Offset | Type | Meaning |
| --- | --- | --- |
| 0 | 4 bytes | ASCII DSMP |
| 4 | u8 | version=1 |
| 5 | u8 | format=1: packed signed 24-bit LE; format=2: signed 32-bit LE |
| 6 | u8 | channels, 1 or 2 |
| 7 | u8 | header length=32 |
| 8 | u32 | sample rate in Hz, 8000..192000 |
| 12 | u32 | packet sequence (wraps) |
| 16 | u64 | index of first sample frame (wraps) |
| 24 | u32 | frame count, 1..4096 |
| 28 | u32 | cumulative MCU overrun count |
| 32 | bytes | frameCount * channels * bytesPerSample payload |

Format 1 normalizes by 2^23; format 2 by 2^31 (full-scale signed 32-bit,
24-bit ADC samples left-shifted by 8). Sample rate must be measured/configured
correctly by firmware; USB chunk timing is not the sample clock.
Decoder accepts arbitrary split/coalesced chunks, scans for DSMP, validates all
header fields, bounds buffered memory, and counts sequence/sample-index gaps.
There is no CRC in this prototype; a future firmware protocol revision can add it.

Current firmware emits format 1, two channels, 256 frames per packet. It measures
the incoming nominal rate before publishing samples. Sequence/index advance even
when the bounded queue drops a new block. The overrun counter also increments on
acquisition recovery, where the number of physical samples missed is unknown.
Resetting the MCU resets counters; CDC reconnect creates a fresh bridge session.

## Porting a different ADC

Expose a USB CDC serial port and stream the header and payload above as soon
as the host opens it. Keep debug text on a separate interface. ADC register
setup, clocking, DMA, channel ordering and conversion to signed PCM belong in
the new firmware. The original board's USB IDs, DMA block size and I2S slot
layout are independent of the packet format.

For example, a mono 16-bit ADC running at 44.1 kHz can send format 2,
channels 1, sample rate 44100. Convert offset-binary samples to signed values
first if needed, then multiply each signed 16-bit value by 65536 and serialize
as little-endian int32. This maps ADC zero to digital zero and the negative
rail to −1 in the analyzer. Report the capture rate and frame count for the
actual ADC configuration. Advance the first-frame index by frames per packet,
including across any dropped blocks.

For a bring-up check, select **Device input**, apply a known in-range sine
to the ADC and check the reported rate, channel count and dominant frequency.
Inspect the CDC capture counters for gaps and overruns. Size the USB link for
the payload rate (sample rate × channels × bytes per sample) plus headers.
Channel separation requires stereo. Multitone currently supports playback
and capture rates up to 96 kHz even though the stream decoder accepts up to
192 kHz. Choose measurement frequencies within the playback and capture
bandwidth. Voltage calibration depends on the new analog input stage.

## Scope

Demo samples originate explicitly in the browser and exercise the analyzer.
Generator output uses the computer's audio output; it is not MCU DAC output and
is not automatically synchronized with the ADC. RMS/peak/spectrum are relative
to digital full scale. No voltage, calibrated frequency response, THD+N, or
cross-device phase accuracy is claimed by this prototype.
