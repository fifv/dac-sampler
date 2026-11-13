#pragma once
#include <stdint.h>
#define CAPTURE_FRAMES 256u
#define CAPTURE_PACKET_BYTES (32u + CAPTURE_FRAMES * 6u)
typedef struct {
    uint32_t blocks;
    uint32_t rate_hz;
    uint32_t measured_millihz;
    uint32_t overruns;
    uint32_t sai_errors;
    uint32_t last_error;
    uint32_t last_block_ms;
    uint32_t packets_sent;
    uint32_t usb_sessions;
    uint32_t restarts;
} CaptureDiagnostics;
extern volatile CaptureDiagnostics capture_diagnostics;
void capture_init(void);
void capture_service(void);
void capture_set_streaming(int enabled);
const uint8_t *capture_front(void);
void capture_pop(void);
