#include "capture.h"
#include "main.h"
#include "sai.h"
#include <stdatomic.h>
#include <string.h>

// DMA continuously fills alternating halves. The ISR copies a completed half
// into a separate SPSC packet ring, so USB never retains a DMA-owned buffer.
#define PACKET_SLOTS 16u
static uint32_t dma_samples[CAPTURE_FRAMES * 4] __attribute__((aligned(4)));
static DMA_NodeTypeDef dma_node __attribute__((aligned(4)));
static DMA_QListTypeDef dma_queue;
static DMA_HandleTypeDef dma;
static uint8_t packets[PACKET_SLOTS][CAPTURE_PACKET_BYTES];
static _Atomic uint32_t produced, consumed;
static volatile int streaming;
static volatile int recovery_needed;
static uint32_t sequence;
static uint64_t frame_index;
static uint32_t rate_start_cycles, rate_frames;
static int rate_started;
volatile CaptureDiagnostics capture_diagnostics;

static void put32(uint8_t *p, uint32_t value) {
    p[0] = value; p[1] = value >> 8; p[2] = value >> 16; p[3] = value >> 24;
}

static uint32_t nominal_rate(uint32_t hz) {
    static const uint32_t rates[] = {8000, 11025, 16000, 22050, 32000, 44100, 48000, 88200, 96000, 176400, 192000};
    for (unsigned i = 0; i < sizeof rates / sizeof rates[0]; ++i) {
        uint32_t delta = hz > rates[i] ? hz - rates[i] : rates[i] - hz;
        if (delta < rates[i] / 100) return rates[i];
    }
    return hz >= 8000 && hz <= 192000 ? hz : 0;
}

static void completed(unsigned half) {
    uint32_t now = DWT->CYCCNT;
    capture_diagnostics.blocks++;
    capture_diagnostics.last_block_ms = HAL_GetTick();
    if (!rate_started) {
        rate_started = 1;
        rate_start_cycles = now;
        rate_frames = 0;
    } else {
        rate_frames += CAPTURE_FRAMES;
        uint32_t elapsed = now - rate_start_cycles;
        if (elapsed >= SystemCoreClock) {
            uint32_t millihz = (uint64_t)rate_frames * SystemCoreClock * 1000 / elapsed;
            capture_diagnostics.measured_millihz = millihz;
            capture_diagnostics.rate_hz = nominal_rate((millihz + 500) / 1000);
            rate_start_cycles = now;
            rate_frames = 0;
        }
    }
    uint32_t seq = sequence++;
    uint64_t first = frame_index;
    frame_index += CAPTURE_FRAMES;
    if (!streaming || !capture_diagnostics.rate_hz) return;
    uint32_t write = atomic_load_explicit(&produced, memory_order_relaxed);
    uint32_t read = atomic_load_explicit(&consumed, memory_order_acquire);
    if (write - read >= PACKET_SLOTS) {
        capture_diagnostics.overruns++;
        return;
    }
    uint8_t *packet = packets[write % PACKET_SLOTS];
    memcpy(packet, "DSMP\x01\x01\x02\x20", 8);
    put32(packet + 8, capture_diagnostics.rate_hz);
    put32(packet + 12, seq);
    put32(packet + 16, first);
    put32(packet + 20, first >> 32);
    put32(packet + 24, CAPTURE_FRAMES);
    put32(packet + 28, capture_diagnostics.overruns);
    const uint32_t *source = dma_samples + half * CAPTURE_FRAMES * 2;
    // SAI 24-bit receive data is right-aligned in DR; transmit its low 24 bits.
    for (unsigned i = 0; i < CAPTURE_FRAMES * 2; ++i) {
        uint32_t sample = source[i];
        packet[32 + i * 3] = sample;
        packet[33 + i * 3] = sample >> 8;
        packet[34 + i * 3] = sample >> 16;
    }
    atomic_store_explicit(&produced, write + 1, memory_order_release);
}

void HAL_SAI_RxHalfCpltCallback(SAI_HandleTypeDef *sai) {
    if (sai == &hsai_BlockB1) completed(0);
}
void HAL_SAI_RxCpltCallback(SAI_HandleTypeDef *sai) {
    if (sai == &hsai_BlockB1) completed(1);
}
void HAL_SAI_ErrorCallback(SAI_HandleTypeDef *sai) {
    if (sai != &hsai_BlockB1) return;
    capture_diagnostics.sai_errors++;
    capture_diagnostics.last_error = sai->ErrorCode;
    recovery_needed = 1;
}
void GPDMA1_Channel2_IRQHandler(void) { HAL_DMA_IRQHandler(&dma); }
void SAI1_IRQHandler(void) { HAL_SAI_IRQHandler(&hsai_BlockB1); }

void capture_init(void) {
    CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
    DWT->CYCCNT = 0;
    DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;
    DMA_NodeConfTypeDef node = {0};
    node.NodeType = DMA_GPDMA_LINEAR_NODE;
    node.Init.Request = GPDMA1_REQUEST_SAI1_B;
    node.Init.BlkHWRequest = DMA_BREQ_SINGLE_BURST;
    node.Init.Direction = DMA_PERIPH_TO_MEMORY;
    node.Init.SrcInc = DMA_SINC_FIXED;
    node.Init.DestInc = DMA_DINC_INCREMENTED;
    node.Init.SrcDataWidth = DMA_SRC_DATAWIDTH_WORD;
    node.Init.DestDataWidth = DMA_DEST_DATAWIDTH_WORD;
    node.Init.SrcBurstLength = 1;
    node.Init.DestBurstLength = 1;
    node.Init.TransferAllocatedPort = DMA_SRC_ALLOCATED_PORT0 | DMA_DEST_ALLOCATED_PORT0;
    node.Init.TransferEventMode = DMA_TCEM_BLOCK_TRANSFER;
    node.TriggerConfig.TriggerPolarity = DMA_TRIG_POLARITY_MASKED;
    node.DataHandlingConfig.DataAlignment = DMA_DATA_RIGHTALIGN_ZEROPADDED;
    node.SrcAddress = (uint32_t)&SAI1_Block_B->DR;
    node.DstAddress = (uint32_t)dma_samples;
    node.DataSize = sizeof dma_samples;
    if (HAL_DMAEx_List_BuildNode(&node, &dma_node) != HAL_OK ||
        HAL_DMAEx_List_InsertNode_Tail(&dma_queue, &dma_node) != HAL_OK ||
        HAL_DMAEx_List_SetCircularMode(&dma_queue) != HAL_OK) Error_Handler();
    dma.Instance = GPDMA1_Channel2;
    dma.InitLinkedList.Priority = DMA_HIGH_PRIORITY;
    dma.InitLinkedList.LinkStepMode = DMA_LSM_FULL_EXECUTION;
    dma.InitLinkedList.LinkAllocatedPort = DMA_LINK_ALLOCATED_PORT0;
    dma.InitLinkedList.TransferEventMode = DMA_TCEM_BLOCK_TRANSFER;
    dma.InitLinkedList.LinkedListMode = DMA_LINKEDLIST_CIRCULAR;
    if (HAL_DMAEx_List_Init(&dma) != HAL_OK ||
        HAL_DMA_ConfigChannelAttributes(&dma, DMA_CHANNEL_NPRIV) != HAL_OK ||
        HAL_DMAEx_List_LinkQ(&dma, &dma_queue) != HAL_OK) Error_Handler();
    __HAL_LINKDMA(&hsai_BlockB1, hdmarx, dma);
    HAL_NVIC_SetPriority(GPDMA1_Channel2_IRQn, 5, 0);
    HAL_NVIC_EnableIRQ(GPDMA1_Channel2_IRQn);
    HAL_NVIC_SetPriority(SAI1_IRQn, 5, 0);
    HAL_NVIC_EnableIRQ(SAI1_IRQn);
    capture_diagnostics.last_block_ms = HAL_GetTick();
    if (HAL_SAI_Receive_DMA(&hsai_BlockB1, (uint8_t *)dma_samples, CAPTURE_FRAMES * 4) != HAL_OK) Error_Handler();
}

void capture_set_streaming(int enabled) {
    // Exclude the producer while clearing pending packets on a USB session change.
    HAL_NVIC_DisableIRQ(GPDMA1_Channel2_IRQn);
    streaming = enabled;
    atomic_store(&consumed, atomic_load(&produced));
    HAL_NVIC_EnableIRQ(GPDMA1_Channel2_IRQn);
}
const uint8_t *capture_front(void) {
    uint32_t read = atomic_load_explicit(&consumed, memory_order_relaxed);
    if (read == atomic_load_explicit(&produced, memory_order_acquire)) return NULL;
    return packets[read % PACKET_SLOTS];
}
void capture_pop(void) { atomic_fetch_add_explicit(&consumed, 1, memory_order_release); }

void capture_service(void) {
    if (!recovery_needed && HAL_GetTick() - capture_diagnostics.last_block_ms < 250) return;
    HAL_NVIC_DisableIRQ(GPDMA1_Channel2_IRQn);
    HAL_NVIC_DisableIRQ(SAI1_IRQn);
    HAL_SAI_DMAStop(&hsai_BlockB1);
    capture_diagnostics.overruns++;
    capture_diagnostics.restarts++;
    capture_diagnostics.rate_hz = 0;
    capture_diagnostics.last_block_ms = HAL_GetTick();
    rate_started = 0;
    recovery_needed = 0;
    // Already queued complete packets remain valid; the next packet reports loss.
    if (HAL_SAI_Receive_DMA(&hsai_BlockB1, (uint8_t *)dma_samples, CAPTURE_FRAMES * 4) != HAL_OK) Error_Handler();
    HAL_NVIC_EnableIRQ(SAI1_IRQn);
    HAL_NVIC_EnableIRQ(GPDMA1_Channel2_IRQn);
}
