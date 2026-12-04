#include <Arduino.h>

// ================= Pin Configuration =================
// Avoid pins used for PSRAM/Flash (GPIO 26-37) or strapping pins.
#define EXTERNAL_UART_RX_PIN 18  // Connect to the RFD900x TX
#define EXTERNAL_UART_TX_PIN 17  // Connect to the RFD900x RX

// ================= Baud Rates =================
#define PC_BAUD_RATE       115200  // Speed for Host PC <-> ESP32-S3 (USB-CDC)
#define EXTERNAL_BAUD_RATE 57600   // Speed for ESP32-S3 <-> RFD900x Modem

HardwareSerial ExternalSerial(1);

void setup() {
    // Initialize USB-CDC Serial to Host PC without plain-text banners so
    // binary telemetry framing stays clean.
    Serial.begin(PC_BAUD_RATE);

    ExternalSerial.setRxBufferSize(1024);
    ExternalSerial.begin(EXTERNAL_BAUD_RATE, SERIAL_8N1, EXTERNAL_UART_RX_PIN, EXTERNAL_UART_TX_PIN);
}

void loop() {
    uint8_t buf[256];
    const int avail = ExternalSerial.available();
    if (avail > 0) {
        const size_t to_read = (avail > static_cast<int>(sizeof(buf))) ? sizeof(buf) : static_cast<size_t>(avail);
        const size_t n = ExternalSerial.readBytes(buf, to_read);
        if (n > 0) {
            Serial.write(buf, n);
        }
    } else {
        delay(1);
    }
}
