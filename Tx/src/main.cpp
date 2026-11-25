#include <Arduino.h>
#include "driver/twai.h"

#define CAN_TX_PIN GPIO_NUM_17
#define CAN_RX_PIN GPIO_NUM_18
#define TX_PERIOD_MS 200

static uint32_t counter = 0;

void setup() {
    Serial.begin(115200);
    while (!Serial && millis() < 3000);

    // 1. General configuration: Normal mode, GPIO assignment
    twai_general_config_t g_config = TWAI_GENERAL_CONFIG_DEFAULT(CAN_TX_PIN, CAN_RX_PIN, TWAI_MODE_NORMAL);
    
    // 2. Timing configuration: 500 kbps bit rate
    twai_timing_config_t t_config = TWAI_TIMING_CONFIG_500KBITS();
    
    // 3. Filter configuration: Accept all incoming frames
    twai_filter_config_t f_config = TWAI_FILTER_CONFIG_ACCEPT_ALL();

    // Install and start the TWAI driver
    if (twai_driver_install(&g_config, &t_config, &f_config) != ESP_OK) {
        Serial.println("[TX] Failed to install TWAI driver");
        while (true);
    }

    if (twai_start() != ESP_OK) {
        Serial.println("[TX] Failed to start TWAI driver");
        while (true);
    }

    Serial.println("[TX] TWAI driver initialized at 500 kbps.");
}

void loop() {
    twai_message_t tx_msg = {};
    tx_msg.identifier = 0x10A;       // 11-bit standard ID
    tx_msg.extd = 0;                 // Standard frame format
    tx_msg.rtr = 0;                  // Data frame (not remote transmission request)
    tx_msg.data_length_code = 4;     // 4-byte payload (uint32_t)

    // Pack 32-bit counter in big-endian byte order
    tx_msg.data[0] = (counter >> 24) & 0xFF;
    tx_msg.data[1] = (counter >> 16) & 0xFF;
    tx_msg.data[2] = (counter >> 8)  & 0xFF;
    tx_msg.data[3] = counter & 0xFF;

    esp_err_t result = twai_transmit(&tx_msg, pdMS_TO_TICKS(100));
    if (result == ESP_OK) {
        Serial.printf("[TX] Sent ID: 0x%03X | Counter: %lu\n", tx_msg.identifier, counter);
        counter++;
    } else {
        Serial.printf("[TX] Transmission failed (err: 0x%X)\n", result);
    }

    delay(TX_PERIOD_MS);
}