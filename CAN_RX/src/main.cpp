#include <Arduino.h>
#include "driver/twai.h"

constexpr gpio_num_t CAN_TX_PIN = GPIO_NUM_17;
constexpr gpio_num_t CAN_RX_PIN = GPIO_NUM_18;

void setup() {
    Serial.begin(115200);

    twai_general_config_t g_config = TWAI_GENERAL_CONFIG_DEFAULT(CAN_TX_PIN, CAN_RX_PIN, TWAI_MODE_NORMAL);
    twai_timing_config_t t_config = TWAI_TIMING_CONFIG_500KBITS();
    twai_filter_config_t f_config = TWAI_FILTER_CONFIG_ACCEPT_ALL();

    if (twai_driver_install(&g_config, &t_config, &f_config) != ESP_OK) {
        Serial.println("TWAI driver installation failed");
        while (true) delay(1000);
    }

    if (twai_start() != ESP_OK) {
        Serial.println("TWAI driver start failed");
        while (true) delay(1000);
    }

    Serial.println("TWAI Receiver initialized.");
}

void loop() {
    twai_message_t rx_msg;
    esp_err_t status = twai_receive(&rx_msg, pdMS_TO_TICKS(100));

    if (status == ESP_OK) {
        Serial.printf("Received ID: 0x%03X | DLC: %d | Raw: ", rx_msg.identifier, rx_msg.data_length_code);
        for (int i = 0; i < rx_msg.data_length_code; i++) {
            Serial.printf("%02X ", rx_msg.data[i]);
        }

        if (!rx_msg.rtr && rx_msg.data_length_code == 4) {
            uint32_t value = ((uint32_t)rx_msg.data[0] << 24) |
                             ((uint32_t)rx_msg.data[1] << 16) |
                             ((uint32_t)rx_msg.data[2] << 8)  |
                             ((uint32_t)rx_msg.data[3]);
            Serial.printf("| Decoded Value: %lu", value);
        }
        Serial.println();
    } else if (status != ESP_ERR_TIMEOUT) {
        Serial.printf("Reception error: %s\n", esp_err_to_name(status));
    }
}