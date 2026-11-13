#include "tusb.h"
#include "stm32u5xx_hal.h"

// Prototype ST CDC identity, matching the local bridge's default filter.
static const tusb_desc_device_t device = {
    .bLength = sizeof(tusb_desc_device_t), .bDescriptorType = TUSB_DESC_DEVICE,
    .bcdUSB = 0x0200, .bDeviceClass = TUSB_CLASS_MISC,
    .bDeviceSubClass = MISC_SUBCLASS_COMMON, .bDeviceProtocol = MISC_PROTOCOL_IAD,
    .bMaxPacketSize0 = 64, .idVendor = 0x0483, .idProduct = 0x5740,
    .bcdDevice = 0x0100, .iManufacturer = 1, .iProduct = 2,
    .iSerialNumber = 3, .bNumConfigurations = 1,
};
uint8_t const *tud_descriptor_device_cb(void) { return (uint8_t const *)&device; }

static const uint8_t configuration[] = {
    TUD_CONFIG_DESCRIPTOR(1, 2, 0, TUD_CONFIG_DESC_LEN + TUD_CDC_DESC_LEN, 0, 100),
    TUD_CDC_DESCRIPTOR(0, 4, 0x81, 8, 0x02, 0x82, 64),
};
uint8_t const *tud_descriptor_configuration_cb(uint8_t index) {
    (void)index;
    return configuration;
}
uint16_t const *tud_descriptor_string_cb(uint8_t index, uint16_t language) {
    (void)language;
    static uint16_t descriptor[33];
    const char *text = "";
    char serial[25];
    unsigned length = 0;
    if (index == 0) { descriptor[1] = 0x0409; length = 1; }
    else {
        switch (index) {
        case 1: text = "dac-sampler"; break;
        case 2: text = "PCM1808 Sampler"; break;
        case 3: {
            const uint32_t uid[] = {HAL_GetUIDw0(), HAL_GetUIDw1(), HAL_GetUIDw2()};
            for (unsigned i = 0; i < 24; ++i)
                serial[i] = "0123456789ABCDEF"[(uid[i / 8] >> (28 - 4 * (i % 8))) & 15];
            serial[24] = 0;
            text = serial;
            break;
        }
        case 4: text = "Raw stereo PCM"; break;
        default: return NULL;
        }
        while (text[length] && length < 32) { descriptor[1 + length] = text[length]; ++length; }
    }
    descriptor[0] = (TUSB_DESC_STRING << 8) | (2 * length + 2);
    return descriptor;
}
