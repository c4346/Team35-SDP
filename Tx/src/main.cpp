#include <Arduino.h>
#include "driver/twai.h"
#include "telemetry_protocol.h"

namespace {

// CAN (TWAI) pins
constexpr gpio_num_t CAN_TX_PIN = GPIO_NUM_17;
constexpr gpio_num_t CAN_RX_PIN = GPIO_NUM_18;

// RFD900x Modem UART1 pins (avoid PSRAM/Flash GPIO 26-37 and strapping pins)
constexpr int MODEM_UART_RX_PIN = 8;  // Connect to RFD900x TX
constexpr int MODEM_UART_TX_PIN = 9;  // Connect to RFD900x RX
constexpr uint32_t MODEM_BAUD_RATE = 57600;

HardwareSerial ModemSerial(1);

uint8_t tx_seq = 0;
uint32_t rx_frames = 0;
uint32_t tx_bytes = 0;
uint32_t rx_errors = 0;
uint32_t last_log_ms = 0;

void forward_can_frame(const twai_message_t& msg) {
    if (msg.rtr || msg.extd || msg.data_length_code > telemetry::MAX_CAN_DLC) {
        return;
    }

    uint8_t packet[telemetry::MAX_ENCODED_PACKET_SIZE];
    const size_t len = telemetry::encode_can_frame(
        tx_seq++,
        millis(),
        static_cast<uint16_t>(msg.identifier),
        msg.data_length_code,
        msg.data,
        packet);

    if (len > 0) {
        ModemSerial.write(packet, len);
        rx_frames++;
        tx_bytes += len;
    }
}

}  // namespace

void setup() {
    Serial.begin(115200);
    ModemSerial.begin(MODEM_BAUD_RATE, SERIAL_8N1, MODEM_UART_RX_PIN, MODEM_UART_TX_PIN);

    twai_general_config_t g_config = TWAI_GENERAL_CONFIG_DEFAULT(CAN_TX_PIN, CAN_RX_PIN, TWAI_MODE_NORMAL);
    g_config.rx_queue_len = 32;
    twai_timing_config_t t_config = TWAI_TIMING_CONFIG_500KBITS();
    twai_filter_config_t f_config = TWAI_FILTER_CONFIG_ACCEPT_ALL();

    if (twai_driver_install(&g_config, &t_config, &f_config) != ESP_OK) {
        Serial.println("[Tx] TWAI driver installation failed");
        while (true) delay(1000);
    }

    if (twai_start() != ESP_OK) {
        Serial.println("[Tx] TWAI driver start failed");
        while (true) delay(1000);
    }

    Serial.printf("[Tx] TWAI RX (TX=%d, RX=%d) -> Modem UART1 (RX=%d, TX=%d @ %lu baud).\n",
                  CAN_TX_PIN, CAN_RX_PIN, MODEM_UART_RX_PIN, MODEM_UART_TX_PIN,
                  static_cast<unsigned long>(MODEM_BAUD_RATE));
    last_log_ms = millis();
}

void loop() {
    twai_message_t rx_msg;
    esp_err_t status = twai_receive(&rx_msg, pdMS_TO_TICKS(10));

    // Drain any burst of frames queued in the TWAI RX FIFO without extra delay.
    while (status == ESP_OK) {
        forward_can_frame(rx_msg);
        status = twai_receive(&rx_msg, 0);
    }

    if (status != ESP_ERR_TIMEOUT) {
        rx_errors++;
    }

    const uint32_t now = millis();
    if (now - last_log_ms >= 1000) {
        last_log_ms = now;
        Serial.printf("[Tx] frames=%lu bytes=%lu twai_err=%lu\n",
                      static_cast<unsigned long>(rx_frames),
                      static_cast<unsigned long>(tx_bytes),
                      static_cast<unsigned long>(rx_errors));
    }
}
