#include <Arduino.h>
#include <math.h>
#include "driver/twai.h"
#include "esp_random.h"

namespace {

constexpr gpio_num_t CAN_TX_PIN = GPIO_NUM_17;
constexpr gpio_num_t CAN_RX_PIN = GPIO_NUM_18;
constexpr uint32_t SAMPLE_RATE_HZ = 20;
constexpr uint32_t TICK_PERIOD_MS = 1000 / SAMPLE_RATE_HZ;

struct SimState {
    float t = 0.0f;
    float throttle = 0.0f;
    float speed = 0.0f;
    float fuel = 85.0f;
};

SimState sim;
uint32_t next_tick_ms = 0;
uint32_t last_log_ms = 0;
uint32_t tx_ok_count = 0;
uint32_t tx_err_count = 0;

inline float clampf(float v, float lo, float hi) {
    return (v < lo) ? lo : (v > hi) ? hi : v;
}

inline float rand01() {
    return static_cast<float>(esp_random() & 0xFFFFU) / 65535.0f;
}

inline uint8_t to_u8(float v) {
    long rounded = lroundf(clampf(v, 0.0f, 255.0f));
    return static_cast<uint8_t>(rounded);
}

inline void write_u16_le(uint8_t* dst, float v) {
    long rounded = lroundf(clampf(v, 0.0f, 65535.0f));
    uint16_t val = static_cast<uint16_t>(rounded);
    dst[0] = static_cast<uint8_t>(val & 0xFFU);
    dst[1] = static_cast<uint8_t>((val >> 8) & 0xFFU);
}

bool send_can_frame(uint16_t id, const uint8_t* data, uint8_t dlc) {
    twai_message_t tx_msg = {};
    tx_msg.identifier = id;
    tx_msg.extd = 0;
    tx_msg.rtr = 0;
    tx_msg.data_length_code = dlc;
    for (uint8_t i = 0; i < dlc; ++i) {
        tx_msg.data[i] = data[i];
    }

    esp_err_t result = twai_transmit(&tx_msg, pdMS_TO_TICKS(10));
    if (result == ESP_OK) {
        tx_ok_count++;
        return true;
    }
    tx_err_count++;
    return false;
}

void emit_simulated_telemetry() {
    constexpr float dt = static_cast<float>(TICK_PERIOD_MS) / 1000.0f;
    sim.t += dt;
    const float t = sim.t;

    const float pedal = 55.0f + 48.0f * sinf(t * 0.9f) + 14.0f * sinf(t * 3.1f);
    sim.throttle = clampf(pedal, 0.0f, 100.0f);
    const float brake = (pedal < 10.0f) ? clampf((10.0f - pedal) * 60.0f + rand01() * 25.0f, 0.0f, 1200.0f) : 0.0f;

    // Match 20 Hz step dynamics regardless of configured SAMPLE_RATE_HZ
    const float step_scale = dt / 0.05f;
    sim.speed += (8.0f + sim.throttle * 0.62f - sim.speed) * 0.04f * step_scale;
    sim.speed = fmaxf(0.0f, sim.speed - brake * 0.0004f * step_scale);

    uint8_t gear = 0;
    if (sim.speed >= 1.0f) {
        static constexpr float shift_points[] = {12.0f, 22.0f, 34.0f, 46.0f, 60.0f};
        gear = 1;
        for (float sp : shift_points) {
            if (sim.speed >= sp) gear++;
        }
    }

    sim.fuel = fmaxf(0.0f, sim.fuel - (0.002f + sim.throttle * 0.00006f) * step_scale);
    const float fuel = clampf(sim.fuel + (rand01() - 0.5f) * 0.8f, 0.0f, 100.0f);

    const float warm = fminf(3.0f, t * 0.01f);
    auto calc_tyre = [&](float base, float leak) {
        return clampf(base + warm - t * leak + (rand01() - 0.5f) * 0.2f, 0.0f, 40.0f);
    };
    const float tyres[4] = {
        calc_tyre(28.0f, 0.0f),
        calc_tyre(28.4f, 0.0f),
        calc_tyre(27.6f, 0.0f),
        calc_tyre(28.0f, 0.012f),
    };

    const float base_rpm = 1800.0f + sim.speed * 112.0f;
    const float rpm = base_rpm + sim.throttle * 14.0f + rand01() * 80.0f;
    const float coolant = 82.0f + fminf(30.0f, t * 0.03f) + sim.throttle * 0.05f + rand01() * 0.4f;
    const float battery = 13.6f - sim.throttle * 0.012f + rand01() * 0.04f;
    const float oil = 20.0f + base_rpm * 0.0055f + rand01() * 1.5f;

    // 0x100: rpm(u16), spd*10(u16), thr(u8), brk(u16), gear(u8) — little-endian
    uint8_t frame_100[8];
    write_u16_le(&frame_100[0], rpm);
    write_u16_le(&frame_100[2], sim.speed * 10.0f);
    frame_100[4] = to_u8(sim.throttle);
    write_u16_le(&frame_100[5], brake);
    frame_100[7] = gear;
    send_can_frame(0x100, frame_100, sizeof(frame_100));

    // 0x101: (clt+40)*10(u16), bat*1000(u16), oil*10(u16) — little-endian
    uint8_t frame_101[6];
    write_u16_le(&frame_101[0], (coolant + 40.0f) * 10.0f);
    write_u16_le(&frame_101[2], battery * 1000.0f);
    write_u16_le(&frame_101[4], oil * 10.0f);
    send_can_frame(0x101, frame_101, sizeof(frame_101));

    // 0x102: fuel*2(u8), tfl*5(u8), tfr*5(u8), trl*5(u8), trr*5(u8)
    uint8_t frame_102[5] = {
        to_u8(fuel * 2.0f),
        to_u8(tyres[0] * 5.0f),
        to_u8(tyres[1] * 5.0f),
        to_u8(tyres[2] * 5.0f),
        to_u8(tyres[3] * 5.0f),
    };
    send_can_frame(0x102, frame_102, sizeof(frame_102));
}

}  // namespace

void setup() {
    Serial.begin(115200);

    twai_general_config_t g_config = TWAI_GENERAL_CONFIG_DEFAULT(CAN_TX_PIN, CAN_RX_PIN, TWAI_MODE_NORMAL);
    twai_timing_config_t t_config = TWAI_TIMING_CONFIG_500KBITS();
    twai_filter_config_t f_config = TWAI_FILTER_CONFIG_ACCEPT_ALL();

    if (twai_driver_install(&g_config, &t_config, &f_config) != ESP_OK) {
        Serial.println("[CAN_Tx] Failed to install TWAI driver");
        while (true) delay(1000);
    }

    if (twai_start() != ESP_OK) {
        Serial.println("[CAN_Tx] Failed to start TWAI driver");
        while (true) delay(1000);
    }

    Serial.printf("[CAN_Tx] TWAI initialized at 500 kbps, streaming at %lu Hz.\n",
                  static_cast<unsigned long>(SAMPLE_RATE_HZ));
    next_tick_ms = millis();
    last_log_ms = next_tick_ms;
}

void loop() {
    const uint32_t now = millis();
    if (static_cast<int32_t>(now - next_tick_ms) >= 0) {
        // Advance cadence without accumulating drift; snap forward if severely behind.
        next_tick_ms += TICK_PERIOD_MS;
        if (static_cast<int32_t>(now - next_tick_ms) >= static_cast<int32_t>(TICK_PERIOD_MS * 4)) {
            next_tick_ms = now + TICK_PERIOD_MS;
        }
        emit_simulated_telemetry();
    }

    if (now - last_log_ms >= 1000) {
        last_log_ms = now;
        Serial.printf("[CAN_Tx] TX ok=%lu err=%lu rpm_spd=%.1f mph\n",
                      static_cast<unsigned long>(tx_ok_count),
                      static_cast<unsigned long>(tx_err_count),
                      sim.speed);
    }

    delay(1);
}
