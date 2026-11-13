# Frequency-response prototype

Use the Vite app at http://localhost:5161. The Go bridge on port 18787 forwards
the MCU's live sample bytes; sweep generation, detection, fitting, and plotting
belong to the frontend.

Choose **Headphones (2- Realtek(R) Audio)** in the Generator output selector.
If device names are hidden, use the explicit device-discovery button. Verify
the live PCM1808 connection, then press **Start sweep** in Frequency response.
Both output channels carry the same sine. Capture ADC 1 or ADC 2 independently;
the current cable/module maps PC left to ADC 2 and PC right to ADC 1.

Default settings are 20 Hz–20 kHz, 31 logarithmic points plus an exact 1 kHz
reference, −30 dBFS peak excitation, and ADC 1. Sweep settings and output choice
persist; playback and measurement results do not automatically resume on refresh.
The graph opens in a bass detail view (20–200 Hz), with finer logarithmic ticks
and an automatic vertical scale starting around ±0.5 dB. Full range restores the
complete sweep view. This display preference persists independently of sweep
settings, and changing it does not generate audio or add measurement points.
At the default range and 31 logarithmic points, 11 tones lie between 20 and
200 Hz (approximately 20, 25.2, 31.7, 39.9, 50.2, 63.2, 79.6, 100.2, 126.2,
158.9, and 200 Hz). Increase Points for finer sampling of the response curve.
The manual generator stops before sweeping. Stop sweep ends playback immediately.
The selected explicit audio endpoint is used; there is no system-default fallback.

## Measurement method

Each frequency gets a nonoverlapping capture window containing at least 8 cycles
and 4096 samples, rounded to a power of two. The frontend identifies the actual
tone frequency using an FFT followed by sine/cosine/DC least-squares fitting.
It tolerates independent playback/capture clocks within ±0.5%, and measures fitted
fundamental amplitude rather than broadband RMS or a single FFT bin.
At 48 kHz, a 20 Hz tone uses 32,768 samples per window (about 683 ms), while
a 100 Hz tone uses 4096 samples (about 85 ms). Longer low-frequency windows
support amplitude estimation; they do not increase the number of sweep tones.

The first matching window is discarded for settling. Two subsequent matching
windows must agree within 0.4 dB, then their linear amplitudes are averaged. Tone
fundamental/residual ratio must exceed 12 dB, the tone must exceed −100 dBFS, and
frequency must match. Residual includes noise and distortion; this is not a
calibrated SNR or THD measurement. Settling is a practical heuristic, not proof
of full analog settling, latency synchronization, or clock-drift calibration.

The 1 kHz reference is measured first, then the remaining tones run from low to
high. Each bass point therefore appears as soon as it is measured, normalized
by the reference. The reference is measured only once; the graph sorts points
by frequency and does not connect across unmeasured planned tones. The range
must include 1 kHz, and the highest
frequency must stay below 45% of both sample rates. No ADC calibration is applied:
the curve includes headphone DAC/output stage, OS processing, cable, analog input,
and PCM1808. It is not an isolated-DUT transfer function and has no phase result.

Clipping, sequence/sample gaps, rate changes, lost output, stale capture, or
failure to find a stable tone stop the sweep and label partial results incomplete.
Changing output or hiding the page also stops playback. Never interpret failed
or cancelled partial curves as completed measurements.

## Verification on 2026-11-09

48 frontend tests passed, including clock mismatch/noncoherent tones, DC/noise,
known flat/low-pass curves, clipping, packet loss, timeouts, and cancellation
during pending route setup. The production build passes; development uses Vite.

The connected hardware completed all 32 points using the actual frontend
ResponseRunner, packet decoder, and DSP under Node. Because Codex browser control
timed out, a test-only named WASAPI adapter replaced Web Audio playback for this
hardware check. Thus the real analog path and frontend algorithm were exercised
before browser access recovered.

Realtek headphones received −30 dBFS excitation; JC remained the system default.
ADC 1 at 48 kHz measured approximately −0.050 dB at 20 Hz and +0.911 dB at 20 kHz
relative to 1 kHz. All 32 points passed the stability/quality gates, with zero
discarded bytes, invalid headers, sequence/sample gaps, or overruns. Playback
stopped on completion. This one uncalibrated run is stored in
`measurements/2026-11-09-headphone-adc1.json`.

After restarting Codex, browser control recovered. A second, fully browser-driven
sweep at http://127.0.0.1:5177 completed 32/32 points using Web Audio routed to
Realtek headphones at −30 dBFS and live ADC 1 capture at 48 kHz. The UI displayed
the completed relative-response curve, returned to Start sweep, and capture
returned to its quiet baseline after automatic playback stop. Capture health
showed zero discontinuities, MCU overruns, and resynchronization bytes. The
backend's pre-existing dropped-byte total (158,364) stayed unchanged during this
run. The screenshot is `build/browser-frequency-response.png`; it is separate
from the earlier native-adapter JSON measurement.

For repeatable hardware diagnostics (this emits audio on the exact named output):

```bash
frontend/node_modules/.bin/tsx tools/check-response.mjs 'Headphones (2- Realtek(R) Audio)'
```

The test adapter requires `uv` and installs temporary NumPy/sounddevice packages.
It does not add audio generation or DSP to the Go backend. Restarting Codex may
recover browser control; if local servers stop, start `go run .` in `backend/`
and `npm run dev` in `frontend/` from separate Git Bash terminals.

## Multitone measurement mode

Select **Method → Multitone**, then **Measure multitone**. Settings are saved
separately from stepped sine; the initial multitone combined peak is −24 dBFS.
For the current connection, choose **Speakers (TOPPING USB DAC)** as output;
JC remains the music device. No playback starts automatically or uses a default
route. All tones play together, and playback stops as soon as capture finishes,
before analysis. Stop, route loss, stream gaps, rate changes, clipping, a hidden
page, or a stalled stream invalidate the measurement and stop output.

The signal is a seamless one-second mono buffer sent to both output channels.
Logarithmic frequencies snap to integer Hz; duplicates merge, and grid tones
within 10 Hz of 1 kHz are replaced by the exact reference. The actual tone count
is shown. Five deterministic phase sets are evaluated and the waveform with
the lowest sampled crest factor is normalized before applying the **combined**
peak setting. This setting is not the amplitude of each individual tone. The
completed result reports the per-tone output level as well as capture/playback
rates, clock offset, and record duration.

At 48 kHz capture, the default 31-point plan uses 65,536 samples (1.365 s).
Dense 96/101-point plans use 262,144 samples (5.461 s). A 0.35-second settling
interval precedes capture. Preparation and analysis add processing time. The
capture window is at least one second, eight lowest-tone cycles, and four
cycles of the nearest tone spacing, rounded to a power of two. Supported
playback/capture rates are 8–96 kHz, with an upper tone limit of 45% of both
rates. Very narrow/dense ranges that cannot establish a reliable clock fail
with a planning error.

Waveform generation and analysis run in a worker. The frontend matches isolated
tone peaks to estimate the independent clock ratio (within ±0.5%), then jointly
fits sine/cosine components and DC. This avoids using single FFT-bin heights for
amplitude. Each tone must clear a 15 dB local residual-floor quality gate, and
the 1 kHz reference must pass. A missing/weak tone rejects the complete result;
failed captures never become a completed curve. The displayed residual quality
is total fitted AC power relative to residual power, not calibrated SNR/THD+N.

This mode is faster because frequencies share one capture. The tradeoffs are
lower per-tone level at a fixed combined peak, slower measurements for close
bass tones, and possible distortion/interference at test-tone frequencies.
Distortion exactly coincident with a tone cannot be separated from that tone's
response. Compare with stepped sine before treating small deviations as a DUT
characteristic. The curve still includes the full output/cable/ADC path.

Synthetic tests cover flat and low-pass responses, unknown phase, DC/noise,
different playback/capture rates, ±4500 ppm clock error, and dense bass tones.
Response error in those test cases stays below 0.025 dB. Lifecycle tests cover
routing, cancellation during preparation/analysis, gaps, clipping, timeouts,
missing tones, and route loss. These synthetic checks are not ADC calibration.

### Live multitone verification on 2026-11-10

The Vite browser app completed 97/97 tones through **Speakers (TOPPING USB DAC)**
at −24 dBFS combined peak, with native playback at 96 kHz and PCM1808 ADC 1
capture at 48 kHz. The record was 5.461 seconds, estimated clock offset about
+7 ppm, and fitted-AC/residual quality 33.9 dB. Each generated tone was about
−52.8 dBFS. Playback stopped after capture and the input returned to its quiet
baseline. Screenshot: `build/topping-multitone-complete.png`.

A separate 32-point stepped-sine check on the same TOPPING/ADC path at −24 dBFS
per tone also completed. Both plots show a broad treble rise and a downturn near
20 kHz. This qualitative cross-check supports a shared-path origin rather than
a stepped-sweep-only error; it does not identify which hardware or playback
stage causes the response. Screenshot: `build/topping-stepped-comparison.png`.

### Playback-path isolation on 2026-11-10

Controlled native tests now separate the treble rise from the 20 kHz drop.
Every analog test used the same TOPPING output, cable, PCM1808 ADC 1 at 48 kHz,
frontend ResponseRunner/least-squares DSP, and −30 dBFS generated sine level.
Only the named TOPPING endpoint was opened. JC remained the system-default/music
output, and no OS volume, default-device, enhancement, EQ, or DAC settings changed.

| Playback path | 10.024 kHz | 15.887 kHz | 20 kHz |
| --- | ---: | ---: | ---: |
| WASAPI shared, 48 kHz | +0.725 dB | +0.718 dB | −1.282 dB |
| WASAPI exclusive, 48 kHz | −0.030 dB | −0.290 dB | −2.291 dB |
| WASAPI exclusive, 96 kHz | −0.028 dB | −0.126 dB | −0.147 dB |

All values are relative to the captured 1 kHz reference. All 32 points completed
in each sweep. Returning to shared 48 kHz reproduced the original shared sweep
within 0.020 dB over the full range. No sequence/sample gaps, invalid headers,
or discarded bytes occurred; the MCU's cumulative overrun count stayed at its
pre-existing value of 3. An independent AC-RMS calculation on both raw ADC
channels confirmed the shape; ADC 1 RMS and fitted response differed by less
than 0.012 dB at the measured points from 7.96 to 20 kHz. RMS uses the latest
stable window and is an independent cross-check, not identical-window fitting.

A separate test generated −30 dBFS tones and recorded **only TOPPING's digital
WASAPI loopback**, before the analog DAC/ADC chain. Independent NumPy RMS,
without the frontend estimator, measured +0.376 dB at 5 kHz, +0.751 dB at 10 kHz,
and +1.001 dB at 16/20 kHz relative to 1 kHz, identically in both channels.
There were no playback/capture callback errors. This agrees with the analog
shared-minus-exclusive response and isolates the rise to the Windows shared
playback path. It is not caused by the PCM1808, MCU decoding, or frontend FR
estimator. These automated tests did not identify the precise effect/driver
component; the subsequent user-controlled Dolby A/B check below identifies the
responsible processing feature.
Read-only inspection found no values in TOPPING's endpoint FxProperties key;
that alone does not establish absence of shared-path processing. Equalizer APO
is installed, but these measurements do not establish that it is responsible.

**Subsequent user-reported Dolby A/B check:** Dolby Atmos for Headphones was
enabled. On TOPPING, turning it off removed the treble rise. On the built-in
headphone endpoint, choosing Off in the Windows volume menu did not remove the
rise; disabling it inside Dolby Access did produce a flat response. Together
with the digital-loopback and exclusive-mode tests, this identifies active
Dolby processing as the source of the observed boost. These toggle outcomes
were reported by the user, not independently repeated by the automated tools.
The reason the two controls behaved differently on the built-in endpoint is
not established; do not assume the Windows menu alone proves complete bypass.

The measured boost reaches approximately 1 dB relative to 1 kHz. This result
describes only the tested stereo signal, level, and processing state; it is not
a reconstruction of Dolby's complete algorithm. The test sends identical
signals to both output channels, so it cannot distinguish ordinary EQ from
cross-channel processing that changes the summed response. Channel-isolated
excitation, phase/impulse measurements, and level-dependent tests would be
needed to characterize those separately. No Dolby binary was decompiled during
the initial measurement runs. The later static investigation is described below;
no Dolby/Windows settings were changed by the diagnostic tools.

The 20 kHz drop is a separate rate-dependent playback effect: it largely
disappears when **DAC playback** changes to 96 kHz while **ADC capture stays at
48 kHz**. The user confirmed the TOPPING is using minimum-phase slow roll-off,
consistent with this behavior. The remaining approximately −0.15 dB at 20 kHz
is the combined uncalibrated DAC/cable/ADC path and cannot be assigned solely to
the PCM1808. The browser's 96 kHz AudioContext does not imply 96 kHz DAC playback:
TOPPING's Windows shared-mode mix format was 48 kHz during these tests. Merely
requesting 96 kHz in Web Audio would not bypass shared processing or establish
the hardware rate.

WASAPI exclusive mode bypasses the Windows audio engine; see
[Microsoft's device-format documentation](https://learn.microsoft.com/en-us/windows/win32/coreaudio/device-formats).
The available TOPPING slow/fast PCM filters are described in section 5.3 of the
[DX1 II manual](https://dl.topping.audio/marketing/DX1_II_V1.0_EN.pdf).

![Playback-path comparison](measurements/2026-11-10-topping-playback-isolation.png)

Raw results: `measurements/2026-11-10-topping-{shared-48k,exclusive-48k,exclusive-96k,digital-loopback-48k}.json`.
The plot can be regenerated with `uv run --with matplotlib python tools/plot-playback-comparison.py`.
To repeat the native analog sweeps, run these sequentially (each emits test tones):

```bash
frontend/node_modules/.bin/tsx tools/check-response.mjs 'Speakers (TOPPING USB DAC)' --rate 48000
frontend/node_modules/.bin/tsx tools/check-response.mjs 'Speakers (TOPPING USB DAC)' --exclusive --rate 48000
frontend/node_modules/.bin/tsx tools/check-response.mjs 'Speakers (TOPPING USB DAC)' --exclusive --rate 96000
uv run --with numpy --with sounddevice --with PyAudioWPatch python tools/check-playback-loopback.py --output 'Speakers (TOPPING USB DAC)'
```

These are diagnostic adapters, not production backend audio/DSP. The Go backend
remains a thin byte relay, and normal application generation/analysis stays in
the frontend. No response compensation curve has been applied to hide the effect.
The stepped-sine point/level preferences were restored to 96 and −14 dBFS after
the comparison; multitone remains at the user's 96-point setting and −24 dBFS.
JC was not selected as an output. There were no additional capture gaps or MCU
overruns during these comparison runs. The full frontend suite has 78 passing
tests, and the production build includes the separate analysis worker.

### Dolby preset and native-code investigation, 2026-11-10

The user clarified that the control making the built-in headphone response flat
was **More Settings → Dolby Atmos effects for speakers and headphones**, the
master effects switch. It was not the Intelligent equalizer Off tile. The same
screenshot shows **Generic / Default** headphones and Lenovo branding.

Read-only inspection found the matching installed tuning file:

`C:/Windows/System32/DriverStore/FileRepository/dax3_ext_rtk.inf_amd64_81e2129dcad127d3/Headphone_Default_Generic_Default_Atmos3.7.xml`

The configuration has distinct content-processing (`tuning-cp`) and device-
processing (`tuning-vlldp`) sections. In Music, the former selects `ieq_balanced`,
enables Intelligent EQ with amount 8, and disables the separate graphic EQ.
The runtime file `C:/ProgramData/Dolby/DAX3/Runtime.xml` also recorded Music,
`ieq_balanced`, IEQ enabled, and master Dolby enabled when inspected.

Crucially, **a separate audio optimizer is enabled in the device-processing
section**. Its first channel has these 20 raw band gains:

```text
0,0,0,0,0,0,0,0,0,0,0,2,4,6,8,10,12,12,14,16
```

All listed channels carry the same array. The array and enabled state are the
same in Dynamic, Movie, Music, Game, Voice, online-course Voice, and the three
custom profiles. The master `off` profile disables this optimizer. Thus the
Music/IEQ icon is not a visualization of the entire processing chain.

Targeted native decompilation and disassembly were performed with angr and
Capstone. Dolby Access 3.27.12250.0's main DLL has no CLR IL directory, so an
ordinary C# decompilation is not available. The useful processing trace is in
the native `DolbyAPOvlldp.dll`. Two installed versions were inspected; the
DolbyDAXAPI service points to directory `dax3_swc_aposvc.inf_amd64_53c4ecf8d0cb8069`,
whose DLL version is **3.30607.671.0**, SHA-256:

```text
25b8bc3d72b73e9f862580cf2104b30eb28424644842c25806bf7d3572163ca8
```

The relevant trace in that version is:

| Native RVA | Recovered behavior |
| --- | --- |
| `0x1e90` | Convert 40 integer gains (two channels × 20 bands) to floats, multiply by approximately `1/2080`, store them, mark parameters dirty. |
| `0x1ff0` | Store the optimizer enable flag and mark parameters dirty. |
| `0x2040` | Transfer pending gains and enable state into processing state. |
| `0x3667` | Conditionally add the optimizer band gains when enabled. |
| `0x4987` / `0x6dd0` | Scale log-domain gains by `21.5927734375`, then convert to linear amplitudes using an approximate base-2 exponential. |

Ignoring the small exponential approximation error, the recovered scale is:

```text
gain_dB ≈ raw × (1/2080) × 21.5927734375 × 20 log10(2)
        ≈ raw / 16
```

That makes the optimizer array nominally 0 dB through the lower bands, followed
by +0.125, +0.25, +0.375, +0.5, +0.625, +0.75, +0.75, +0.875, and +1 dB.
This is a strong numerical match to the earlier digital-loopback treble shelf.
It identifies a concrete fixed-EQ stage in the installed Lenovo Generic/Default
headphone path, independent of the Balanced target. It is not a bit-exact
simulation of the complete filter bank, nor proof that TOPPING's separate
spatial-provider path loads this same OEM XML file.

The Balanced preset is separately stored as a 20-value **target**. Dolby's
[Intelligent Equalizer description](https://professional.dolby.com/siteassets/pdfs/dolby-pc-entertainment-experience-v4-white-paper.pdf)
explains that it monitors source spectral balance and adjusts EQ toward a
desired tonal balance; it is not a fixed gain preset. This older architecture
document corroborates the target/control distinction found locally, but does
not specify the current Access implementation. Neither its icon nor its raw
target array should be interpreted as the measured total transfer function.

Selected configuration and provenance are saved in
`measurements/2026-11-10-dolby-tuning-inspection.json`; regenerate with
`uv run python tools/inspect-dolby-tuning.py`. Generated native pseudocode and
disassembly remain under `build/dolby-analysis/`, including
`active-vlldp-1e90.c`, `active-vlldp-1ff0.c`, `active-vlldp-2040.c`, and
`active-vlldp-3667.c`. Decompiler types/names are inferred and were checked
against disassembly for the specific gain-scaling and enable operations above.
No DLL was patched, no ACL changed, and no audio settings were modified.

### Optimizer versus Intelligent EQ: deeper native trace

Further static analysis distinguishes the control law from the rendering
implementation. The following conclusions apply to the inspected DAX binaries
and Generic/Default headphone configuration, not every Dolby implementation.

| Feature | What controls its gain | What the traced implementation shows |
| --- | --- | --- |
| Audio optimizer | A stored per-channel, 20-band gain table | Fixed correction added to the log-domain band gains. The surrounding rendering code uses block history, complex-valued transforms, coefficient tables, and buffered reconstruction. This is not a conventional user-configured list of frequency/gain/Q biquads. |
| Intelligent EQ (`ieq_balanced`) | A target spectrum plus strength and recent signal state | A content-dependent multiband controller with per-band history, asymmetric tracking, frequency smoothing, and strength-scaled corrections. The preset is data for that controller, not a fixed PEQ transfer function. |
| `speaker-peq-filters` | A separate explicit filter list | A different setting in the same device-processing configuration. The inspected Generic/Default headphone list is empty. It should not be conflated with `audio-optimizer-bands`. |

**Optimizer rendering evidence.** In `DolbyAPOvlldp.dll` version 3.30607.671.0,
RVA `0x3290` runs block analysis at `0x6a80`, adds the stored optimizer gains
conditionally, combines other gain-control stages, converts gains to linear
amplitudes, and calls the buffered rendering routine at `0x72a0`. That routine
uses delayed block/gain history, coefficient tables, complex multiply/accumulate,
transform dispatch at `0xa570`, and accumulation with retained samples. The
transform dispatcher selects size-specific routines (for example `0x13920`),
whose code contains butterfly-style vector additions/subtractions. This supports
a transform/filter-bank implementation rather than a simple cascade of peaking
biquads. The complete filter-bank design, impulse response, phase, and latency
have not been reconstructed, so do not label it a specific FFT size, linear-phase
FIR, or minimum-phase IIR based on this trace alone.

The optimizer's **own** gains remain fixed with unchanged settings. That does
not make the whole Dolby engine fixed or linear: after the band renderer,
`0x8220` contains signal-peak tracking, smoothed gain control, and output bounds
near ±0.9999. Separate regulator/compressor features also exist. Their presence
does not prove they affected the earlier low-level sine measurements.

**Intelligent EQ evidence.** The content-processing binary inspected was
`DolbyAPOv251.dll` version 3.30607.671.0 in the same service-selected directory,
SHA-256 `f50b2e724a9001b058e51d3f0b0689ab3bedde6ee961768c8ac24aac492d5d5c`.
Its diagnostic strings explicitly distinguish graphic-EQ **gains** from IEQ
**targets**, and identify independent IEQ enable and amount controls.

| Native RVA | Recovered operation |
| --- | --- |
| `0x838d0` → `0xcc10` | Accept IEQ frequency/target arrays separately. Validate/remap the requested 1–20 bands and target range −480…480; mark target parameters dirty. |
| `0xcdf0` | Normalize the enable flag and store it at state offset `0x664`. |
| `0xccd0` | Clamp amount to 0…16, multiply by `1/16`, store at `0x66c`. Music's configured amount 8 therefore becomes 0.5 internally; this is not proof of a perceptually linear "50% effect." |
| `0x2a40` | Copy pending IEQ enable/amount into active fields `0x668`/`0x670`. |
| `0x6c40` → `0xa330` → `0x21270` | Run the active content-processing path, passing IEQ enable, amount, target-related state, and signal-analysis data onward. |
| `0x2e6d0` (complete region through `0x2f2a0`) | Maintain per-band history, choose different update paths for increases/decreases, constrain intermediate values, calculate smoothed corrections, gate their application on the IEQ flag, and multiply by the IEQ strength. |
| `0x3d520` | Smooth across neighboring frequency bands using a symmetric weighted sum and boundary normalization before strength scaling. This operates across the band array, not as a stand-alone time-domain audio FIR. |

For example, the adaptive kernel includes updates structurally equivalent to:

```text
history[band] = previous * coefficient + observation * (1 - coefficient)
```

Different branches choose different coefficients and bounds depending on the
direction of change and other state. A later correction is smoothed across
frequency bands and scaled by the active IEQ amount. This example is a readable
description of verified operations, not a complete replacement algorithm or a
recovered original function name. Decompiled types are imperfect; control and
strength data flow were checked against the assembly instructions.

Consequently, an unchanged optimizer setting can be characterized as a fixed
EQ response when the surrounding dynamics are inactive. An IEQ preset cannot
be assigned one universal FR curve: different spectra and preceding audio can
produce different corrections. A single sine sweep, simultaneous multitone,
and music need not elicit the same IEQ gain. The UI target icon is not a plot of
the optimizer, nor a promise of fixed boost/cut at each frequency.

This agrees with the distinction in Dolby's older
[architecture white paper](https://professional.dolby.com/siteassets/pdfs/dolby-pc-entertainment-experience-v4-white-paper.pdf):
Audio Optimizer applies stored playback-system correction, whereas Intelligent
Equalizer continually adapts spectral balance toward a target. The exact
current adaptation coefficients and full processing chain have not been
reimplemented or validated against arbitrary audio.

Static-analysis scripts and output are under `build/dolby-analysis/trace.py`,
`DolbyAPOvlldp-3290.c`, `DolbyAPOvlldp-72a0.c`, `DolbyAPOvlldp-8220.c`,
`DolbyAPOv251-cc10.c`, `DolbyAPOv251-ccd0.c`, `DolbyAPOv251-21270.c`,
`DolbyAPOv251-2e6d0.c`, and `DolbyAPOv251-3d520.c`, with corresponding assembly.
PE unwind entries sometimes split a logical function into fragments; the
important processing routines were re-analyzed over their complete code regions
rather than treating an initial fragment as the entire function. No playback,
setting changes, binary patching, or injection was used for this investigation.

### IEQ correction law and adaptation timing recovered

The next trace recovered and numerically checked the **20-band IEQ numeric
kernel**, including target conversion, spectral regularization, input history,
correction history, and frequency smoothing. It also checked the separate
transition controller's timing recurrence. This supersedes the preceding
section's statement that adaptation coefficients had not been recovered.

Scope: `DolbyAPOv251.dll` 3.30607.671.0, SHA-256
`f50b2e724a9001b058e51d3f0b0689ab3bedde6ee961768c8ac24aac492d5d5c`, from the
service-selected DriverStore directory recorded above. This is not a complete
reimplementation of Dolby's time-domain audio analysis, rendering, or every
endpoint's processing chain. Original source names are unavailable; the names
below describe recovered operations.

#### Target versus input spectrum

`0x304c` converts raw IEQ target integers by multiplying by `1/2080`.
`0x11a60` converts each result using an approximate base-2 exponential with
multiplier 13, applies the same regularizer used for the tracked input, and
normalizes the resulting vector to sum to one. Ignoring intermediate float32
rounding, the initial target vector is proportional to:

```text
target_linear[i] = exp2_approx(raw_target[i] / 160)
```

This is a target in an internal spectral representation, not a set of PEQ
boost/cut values. Balanced, Detailed, and Warm select different input arrays
for this operation.

For any nonnegative 20-band vector x, the regularizer at `0x25850` is equivalent
up to a common scale to:

```text
r = sum(x[i]^3) / sum(w[i] * x[i]^2)
R(x)[i] = max(x[i], 0.5 * w[i] * r)
```

If the numerator or denominator is nonpositive, r is zero. The actual routine
returns `R(x)/4` and its sum divided by 16; these scale factors cancel in the
subsequent normalized comparison. The fixed 20-element w table is at
`0x129bc0`; its values are in the validation JSON. Consequently, weak bands
receive a spectrum-dependent floor. The controller does not divide by a raw
near-zero FFT bin and demand unbounded gain there.

Let T be the normalized regularized target, and P the normalized regularized
**tracked** input spectrum. The desired correction at `0x2ec8d` / `0x2ed59` is:

```text
desired[i] = k * 0.010738826356828213 * log2_approx(T[i] / P[i])
```

k is a separate upstream steering multiplier, not the user IEQ amount.
These corrections are internal log-gain control values, not dB. The inspected
Music configuration disables MI IEQ steering; the wrapper supplies 1 when that
steering option is disabled. The amount is applied later.

The logarithm at `0x257f0` uses `x = m * 2^e`, `0.5 <= m < 1`, and:

```text
log2_approx(x) = (-4/3 * m + 4) * m + e - 8/3
```

The exponent approximation in `0xda30` / `0xd850` uses `x = n + f`, where
`n = floor(x)` and `0 <= f < 1`:

```text
exp2_approx(x) = 2^n * (1 + 0.686279296875*f
                        + 0.25482177734375*f^2
                        + 0.05889892578125*f^3)
```

The scalar and vector variants have different float32 evaluation order. The
native comparison below checks their numerical agreement, not bit identity.

#### Input tracking and correction tracking are separate

At `0x2e9d6`, the kernel forms its current observation X from the upstream
log-spectrum L and already accumulated band gain G:

```text
X[i] = exp2_approx(93.12004852294922 * (
         clamp(L[i]/4 - 0.09417834877967834 + G[i],
               -0.3436424434185028, 0.1661718487739563)
         - 0.1661718487739563))
```

A second upstream spectrum and a level offset produce a lower tracking bound F
through the same clamp/exponent operation. L and this second spectrum are
already processed internal band data; this formula does not accept raw PCM or
ordinary FFT magnitudes directly.

The first history H follows this asymmetric recurrence (`0x2eb97`):

```text
rising[i] = X[i] >= H[i]
if rising[i]:
    H[i] = rise_alpha[i]*H[i] + (1-rise_alpha[i])*X[i]
elif H[i] < F[i]:
    H[i] = F[i]
else:
    H[i] = max(F[i], fall_alpha*H[i] + (1-fall_alpha)*X[i])
```

H is regularized and normalized to obtain P in the ratio above. A second
history C follows the desired correction (`0x2ed8e`):

```text
if reset or target_changed:
    C[i] = desired[i]
else:
    if C[i] > desired[i] and rising[i]:
        alpha = 0
    elif desired[i] > C[i] and not rising[i]:
        alpha = g * (1 - m * (1 - slow_alpha[i]))
    else:
        alpha = g
    C[i] = alpha*C[i] + (1-alpha)*desired[i]
```

Reset also clears both histories before processing the new observation. Thus
the branch reducing correction while energy rises can update immediately;
increasing correction while energy falls can be much slower. g and m change
with signal history, so a single fixed attack/release specification would be
incorrect.

The final operation smooths C across up to four neighbors on each side, using
distance weights:

```text
[1, 0.7558391094, 0.3252420723, 0.0788359120, 0.0105691534]
```

Per-band normalization handles the truncated kernel at the edges. The result
is bounded below at −1, receives the constant offset `0.0015492858365178108`,
and is multiplied by `amount/16` before addition to the channel gains. Music's
amount 8 supplies 0.5. Disabling IEQ prevents adding the result; the kernel can
still update its internal histories when called. This cross-band smoothing is
not a separate time-domain audio FIR.

#### Actual update interval and time coefficients

The sample-rate selector at `0x13050` selects configuration `0x11dde0` for
48 kHz. Its block length is 256, band count 20, and content-controller pointer
is `0x11aa00`. The processing loop reads that block length at `0x4eb7`, divides
it into four subblocks at `0x4ec7`, then calls the content controller once after
those four subblocks (`0x5f39`–`0x5f9f`). Hence IEQ's nominal control interval
is **256/48000 = 5.3333 ms**, not the browser's analysis interval or ADC packet
size. The 96/192 kHz configurations retain the same interval with 512/1024
samples; separate timing tables exist for 44.1/32 kHz.

At 48 kHz, timing structure `0x127588` contains the correction coefficient
array at `0x11aac0`, input-rise array at `0x11ab20`, and common fall coefficient
`0.9926337003707886` at `0x127598`.

The table uses **half-time**: how long a fixed-coefficient recurrence takes to
halve its remaining difference, `t_half = dt * ln(0.5) / ln(alpha)`.
These are not time-to-completion or whole-chain settling times.

| Band center | Input rise half-time | Input fall half-time | Slow correction half-time, g = m = 1 |
| --- | ---: | ---: | ---: |
| 47 Hz | 9.46 ms | 500 ms | 1.585 s |
| 234 Hz | 10.72 ms | 500 ms | 1.399 s |
| 1,031 Hz | 15.16 ms | 500 ms | 0.990 s |
| 3,000 Hz | 24.81 ms | 500 ms | 0.605 s |
| 4,688 Hz | 34.67 ms | 500 ms | 0.433 s |
| 7,125–19,688 Hz | 51.10 ms | 500 ms | 0.294 s |

The slow correction column describes its coefficient table under the stated
g/m condition. Actual alpha is `g*(1-m*(1-slow_alpha))`. Smaller g speeds
updates; with g near one, smaller m slows them. Other branches use alpha=g or
zero. For one isolated fixed-coefficient stage, 95% convergence takes about
4.32 half-times; cascading these stages with changing g/m prevents assigning
that number directly to a measurement's settling time.

The global transition controller at `0x2db30` supplies g. On reset it becomes
0.01. While the activity test passes, it evolves as:

```text
g_next = 0.9853216409683228*g + (1 - 0.9853216409683228)
```

The remaining distance from g=1 halves every **250 ms**. As g grows, the
ordinary correction branch retains more history. Its below-activity counter
triggers a reset after **47 updates ≈ 250.67 ms**. A separate detector of
large aggregate spectral-level drops can also trigger a reset, so this is
not a universal silence-only reset schedule. Activity uses a log-domain
aggregate and a level-dependent threshold, not merely `PCM == 0`.

The m input comes from `0x2ce00`, through spectrum-shape statistics and a
filtered inter-update spectral-change measure. `0x2d450` applies a bounded
nonlinear per-band mapping and averages absolute changes against its stored
previous values. The final m controller rises immediately to a larger detected
value and otherwise multiplies its previous value by `0.9853216409683228`
(`0x2d3ca`–`0x2d3f4`): another **250 ms half-time**, for that envelope alone.
The upstream shaping/filtering chain feeding this detector has not been
independently reconstructed and validated end to end. This is the remaining
limit on predicting g/m and the complete correction curve from arbitrary PCM.

#### Numerical validation and reproducibility

Run `uv run python tools/validate-dolby-ieq.py` on this installation. The script
checks the binary hash, loads that library into its own process, and invokes
only identified numerical routines on synthetic allocated arrays. It does not
create audio endpoints, play sound, change settings, patch binaries, or inject
into another process. This extends the earlier static-only investigation with
isolated native numeric execution.

The recovered Python equations were compared against the installed routines
using 100 randomized math cases, 600 kernel updates including resets and
target-change flags, and 400 transition-controller updates plus a gradual
crossing into inactivity. Results:

| Comparison | Maximum observed error |
| --- | ---: |
| Approximate log2 | 1.67e−6 absolute |
| Approximate exp2 | 9.43e−8 relative |
| Spectral regularizer | 2.51e−7 relative |
| Normalized Balanced target | 6.78e−9 absolute |
| Tracked input history | 6.34e−6 relative |
| Correction history | 5.28e−8 absolute, internal units |
| Applied correction | 8.52e−9 absolute, internal units |
| Global timing ramp | 1.75e−7 absolute |

Full coefficients, all 20 band timings, provenance, and errors are saved in
`measurements/2026-11-10-dolby-ieq-validation.json`. This verifies the recovered
kernel under synthetic inputs, not bit-exact equality for every possible
input or the whole Dolby audio engine. No claim is made that the separate
TOPPING spatial provider necessarily uses this exact OEM binary/configuration.

For FR interpretation, IEQ is therefore a history-dependent spectral controller.
A stepped sine, multitone, and music can produce different correction curves
with the same Balanced selection. The icon cannot be treated as its fixed
electrical transfer function. The fixed Audio Optimizer table identified above
remains a separate source of the observed treble shelf.

### Audio Optimizer: reconstructed filter topology, phase, and intrinsic delay

The renderer is now reconstructed, rather than identified only as an unspecified
transform/filter bank. An independent NumPy implementation reproduces its
numeric output using the installed coefficient tables. This supersedes the
earlier limitation about an unknown transform size, topology, and phase.

Binary: active `DolbyAPOvlldp.dll` 3.30607.671.0, SHA-256
`25b8bc3d72b73e9f862580cf2104b30eb28424644842c25806bf7d3572163ca8`.
Tests cover both supported block sizes at 48 kHz. They execute isolated numeric
routines in a test process, with no audio endpoint, settings change, or playback.

#### Exact recovered structure

The Audio Optimizer's 20 gains weight a **partitioned frequency-domain FIR
filter bank**, with complex modulation, a short analysis overlap, spectrum and
gain history, and overlap-add synthesis. For fixed gains, this is approximately
the weighted sum of 20 fixed FIR basis responses. It is not a cascade of
frequency/gain/Q peaking biquads. The complete surrounding Dolby engine can
still include other filters and nonlinear stages.

| Configuration | 48-sample blocks | 64-sample blocks |
| --- | ---: | ---: |
| Bank configuration RVA | `0xc8ae0` | `0xcc1e0` |
| Audio samples per block B | 48 | 64 |
| Complex FFT length N | 64 | 80 |
| Stored spectrum/gain partitions P | 5 | 4 |
| Gain bands | 20 | 20 |
| Analysis history/overlap W | 4 samples | 4 samples |
| Synthesized samples before overlap-add | 128 | 160 |
| Synthesis carry, 2N−B | 80 samples | 96 samples |

`0x65f0` selects the bank by block size and sample rate. `0x6820` initializes
the history. `0x6a80` analyzes a block and `0x72a0` renders it. Their transform
wrappers at `0xa630` / `0xa570` use the dispatch table returned by `0x185c0`.
The analysis transform is an N-point forward complex FFT scaled by 1/N; the
synthesis transform is an unscaled forward complex FFT, combined with explicit
conjugation and modulation as described below. Both were checked against NumPy
FFT outputs, including the non-power-of-two N=80 configuration.

The four overlap coefficients are:

```text
w = [0.0954915061593, 0.3454914987087,
     0.6545084714890, 0.90450847148895]
```

For current B-sample input u and the previous block's final four samples v,
construct an N-element real vector a:

```text
a[0:4]   = v * w
a[4:B]   = u[0:B-4]
a[B:B+4] = u[B-4:B] * reverse(w)
a[B+4:N] = 0
```

Multiply by the stored float32 modulation table, approximately
`M[n] = exp(-j*pi*n/(2*N))`, and transform:

```text
X = FFT(a * M) / N
```

The FFT output is reordered into bin order
`[0, N-1, 1, N-2, ..., N/2-1, N/2]` and retained in a P-entry ring. The
renderer also retains the 20 linear band gains associated with each input
block. With K[p,b,k] denoting the recovered sparse complex coefficient tables:

```text
Z[k] = conjugate(sum over partitions p and bands b of
                    X_history[p,k] * gain_history[p,b] * K[p,b,k])
```

Undo the bin permutation, then synthesize:

```text
z = FFT(unpermute(Z)) * M
y = concatenate(real(z), imag(z))
y[0:2*N-B] += previous_carry
emit y[0:B]
previous_carry = y[B:2*N]
```

The carry is retained convolution output, not an IIR feedback filter. The model
preserves gain history, so it also reproduces transitions when the gains change
each block; a single frozen impulse response would not reproduce that behavior.

The exact sparse tables are addressed by the configuration's `+0x50` start-bin
pointer array, `+0x58` count array, and `+0x60` coefficient array. They use
four-real/four-imaginary SIMD storage. The reconstruction script extracts these
into dense K arrays, retaining the original float32 values. No guessed window,
interpolation curve, biquad fit, or generic graphic-EQ implementation is used.

#### Phase and delay for the installed treble table

The measurements below use the previously recovered Generic/Default table:
eleven zeros followed by `2,4,6,8,10,12,12,14,16`, converted through the native
gain scale and exponential approximation. Other gain tables can produce
different phase and group delay; these numbers do not characterize every
possible setting of the filter bank.

**The filter is not strictly linear phase.** Its impulse response is asymmetric
around the dominant sample, with a small trailing component beyond sample 72.
For this gentle treble table it is nevertheless very close to a 36-sample pure
delay across most of the audible band:

| Quantity at 48 kHz | 48-sample blocks | 64-sample blocks |
| --- | ---: | ---: |
| Dominant filter-bank impulse sample | 36 | 36 |
| Bulk peak delay | 0.750 ms | 0.750 ms |
| Maximum phase departure from that pure delay, 20 Hz–20 kHz | 0.602° | 0.610° |
| Group delay over that band | 35.840–36.089 samples | 35.837–36.094 samples |
| Group delay in time | 0.7467–0.7519 ms | 0.7466–0.7520 ms |

For example, the 48-sample configuration gives approximately +0.126 dB and
+0.433° residual phase at 3 kHz, +0.390 dB and +0.379° at 5 kHz, and +0.994 dB
with essentially zero residual phase at 20 kHz. Residual phase means the
36-sample bulk delay has been removed; raw phase still includes
`-360*f*36/48000` degrees. Group delay is computed from the impulse response
using `Re(FFT(n*h[n])/FFT(h[n]))`, avoiding noisy phase finite differences.

Individual basis filters are not all symmetric or identical in length. The
two highest-band responses are approximately symmetric around sample 36, while
many lower-band responses are asymmetric and have later peaks. Thus calling
the whole design a generic linear-phase FIR, or assigning it a conventional
minimum-phase PEQ topology, would be inaccurate. The recovered block equations
and coefficient tables specify its phase without relying on either label.

The following peak-control/limiting stage at `0x8220` adds **12 samples** of
look-ahead delay. Its initialization at `0x28db`–`0x28e8` passes two channels
and a 12-sample history to `0x6670`. In low-level impulse tests, its output is
exactly the renderer output delayed by 12 samples. Therefore:

```text
filter-bank dominant delay:      36 samples = 0.75 ms
following limiter look-ahead:    12 samples = 0.25 ms
combined dominant delay:         48 samples = 1.00 ms at 48 kHz
```

This is the intrinsic sample-domain behavior of these isolated stages, not
Windows playback latency or a measured DAC→ADC round trip. The impulse can
have small nonzero samples before its dominant peak; a peak delay is not a
claim that the first nonzero sample occurs there. Limiting, other enabled
Dolby stages, endpoint adapters, and device buffering can change complete-chain
behavior. Unity band gains also produce the 36-sample dominant bank delay:
the optimizer table changes the shared renderer's response rather than adding
a separate block of buffering within it. This does not assert that an external
Windows/APO bypass retains the same path.

#### Verification and artifacts

Run:

```sh
uv run --with numpy --with matplotlib python tools/reconstruct-dolby-optimizer.py
```

The script checks the exact binary hash before calling internal entrypoints.
It compares the independent float64 NumPy model with the native float32
analysis/render pair for unity gains, the OEM optimizer gains, arbitrary gains,
and gains changing every block. Across 4,096 random input samples per case,
the largest sample-amplitude error was below **2.4e−8**. Tests of all 20 individual
band responses reproduced their weighted sum within **6.4e−8**. Low-level
limiter tests verified the exact additional 12-sample shift.

Every impulse position within each supported block was tested. Small residual
block-position dependence remains, so the implementation should not be claimed
to be an exactly time-invariant, single scalar transfer function at arbitrary
numerical precision:

| Worst difference from position-zero response | 48-sample blocks | 64-sample blocks |
| --- | ---: | ---: |
| Unit-impulse sample amplitude | 2.11e−6 | 7.16e−7 |
| Phase, 20 Hz–20 kHz | 0.00132° | 0.00045° |
| Magnitude, 20 Hz–20 kHz | 0.000173 dB | 0.000103 dB |

The independent block model retains the coefficient tables, modulation, overlap,
and gain history responsible for the implementation's behavior. The phase
curves above use an impulse at position zero; the table bounds the observed
variation over the other positions for this gain setting.

Artifacts:

- `tools/reconstruct-dolby-optimizer.py`: independent block model and native checks.
- `measurements/2026-11-10-dolby-optimizer-reconstruction.json`: provenance,
  dimensions, validation errors, delay, and selected response values.
- `../build/dolby-analysis/optimizer-reconstruction.npz`: extracted complex
  coefficients, modulation/window arrays, impulse responses, all block-position
  tests, and plotted response arrays (path relative to this document).
- `../build/dolby-analysis/optimizer-reconstruction.png` and `.svg`: magnitude,
  residual phase, group delay, and impulse-detail plots.

The gain shelf is reproduced directly from the installed native renderer,
independently of the browser, Windows playback processing, DAC, and PCM1808.
The prior fixed-optimizer explanation of the treble rise therefore now has a
reconstructed digital filter behind it, not only a matching configuration table.
