#include "sampler.h"
#include "main.h"
#include "cmsis_os2.h"
#include "tusb.h"
#include "capture.h"
#include <stdatomic.h>

static _Atomic uint32_t usb_epoch;
void tud_mount_cb(void) { atomic_fetch_add(&usb_epoch, 1); }
void tud_umount_cb(void) { atomic_fetch_add(&usb_epoch, 1); }
void tud_cdc_line_state_cb(uint8_t interface, bool dtr, bool rts) {
    (void)interface; (void)dtr; (void)rts;
    atomic_fetch_add(&usb_epoch, 1);
}

static void usb_task(void *argument) {
    (void)argument;
    for (;;) tud_task();
}

static void usb_init(void) {
    RCC_OscInitTypeDef oscillator = {0};
    oscillator.OscillatorType = RCC_OSCILLATORTYPE_HSI48;
    oscillator.HSI48State = RCC_HSI48_ON;
    if (HAL_RCC_OscConfig(&oscillator) != HAL_OK) Error_Handler();
    RCC_PeriphCLKInitTypeDef clock = {0};
    clock.PeriphClockSelection = RCC_PERIPHCLK_CLK48;
    clock.IclkClockSelection = RCC_CLK48CLKSOURCE_HSI48;
    if (HAL_RCCEx_PeriphCLKConfig(&clock) != HAL_OK) Error_Handler();
    __HAL_RCC_CRS_CLK_ENABLE();
    RCC_CRSInitTypeDef crs = {0};
    crs.Prescaler = RCC_CRS_SYNC_DIV1;
    crs.Source = RCC_CRS_SYNC_SOURCE_USB;
    crs.Polarity = RCC_CRS_SYNC_POLARITY_RISING;
    crs.ReloadValue = __HAL_RCC_CRS_RELOADVALUE_CALCULATE(48000000, 1000);
    crs.ErrorLimitValue = RCC_CRS_ERRORLIMIT_DEFAULT;
    crs.HSI48CalibrationValue = RCC_CRS_HSI48CALIBRATION_DEFAULT;
    HAL_RCCEx_CRSConfig(&crs);
    __HAL_RCC_PWR_CLK_ENABLE();
    HAL_PWREx_EnableVddUSB();
    __HAL_RCC_GPIOA_CLK_ENABLE();
    GPIO_InitTypeDef gpio = {0};
    gpio.Pin = GPIO_PIN_11 | GPIO_PIN_12;
    gpio.Mode = GPIO_MODE_AF_PP;
    gpio.Speed = GPIO_SPEED_FREQ_VERY_HIGH;
    gpio.Alternate = GPIO_AF10_USB;
    HAL_GPIO_Init(GPIOA, &gpio);
    __HAL_RCC_USB_CLK_ENABLE();
    // The core board does not route VBUS to PA9 (used for the debug UART).
    USB_OTG_FS->GCCFG &= ~USB_OTG_GCCFG_VBDEN;
    USB_OTG_FS->GOTGCTL |= USB_OTG_GOTGCTL_BVALOEN | USB_OTG_GOTGCTL_BVALOVAL;
    HAL_NVIC_SetPriority(OTG_FS_IRQn, 6, 0);
    const tusb_rhport_init_t init = {.role = TUSB_ROLE_DEVICE, .speed = TUSB_SPEED_FULL};
    if (!tusb_init(0, &init)) Error_Handler();
    const osThreadAttr_t attr = {.name = "usb", .stack_size = 4096, .priority = osPriorityAboveNormal};
    if (!osThreadNew(usb_task, NULL, &attr)) Error_Handler();
}

void OTG_FS_IRQHandler(void) { tusb_int_handler(0, true); }

void sampler_run(void) {
    usb_init();
    capture_init();
    uint32_t epoch = UINT32_MAX;
    uint32_t offset = 0;
    uint32_t led_ms = 0;
    bool connected = false;
    for (;;) {
        capture_service();
        uint32_t current_epoch = atomic_load(&usb_epoch);
        bool current_connected = tud_cdc_connected();
        if (epoch != current_epoch || connected != current_connected) {
            capture_set_streaming(0);
            tud_cdc_write_clear();
            offset = 0;
            epoch = current_epoch;
            connected = current_connected;
            if (connected) {
                capture_diagnostics.usb_sessions++;
                capture_set_streaming(1);
            }
        }
        // RX is intentionally command-free in protocol v1.
        if (tud_cdc_available()) tud_cdc_read_flush();
        if (connected) {
            const uint8_t *packet;
            while ((packet = capture_front()) != NULL && tud_cdc_write_available()) {
                uint32_t written = tud_cdc_write(packet + offset, CAPTURE_PACKET_BYTES - offset);
                if (!written) break;
                offset += written;
                if (offset == CAPTURE_PACKET_BYTES) {
                    capture_pop();
                    offset = 0;
                    capture_diagnostics.packets_sent++;
                }
            }
            tud_cdc_write_flush();
        }
        if (HAL_GetTick() - led_ms >= 500) {
            led_ms = HAL_GetTick();
            HAL_GPIO_TogglePin(USER_LED_N_GPIO_Port, USER_LED_N_Pin);
        }
        osDelay(1);
    }
}
