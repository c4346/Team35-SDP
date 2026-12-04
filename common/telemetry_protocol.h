#pragma once

#include <stddef.h>
#include <stdint.h>

namespace telemetry {

// Wire packet layout before COBS encoding (all multi-byte integers little-endian):
//   [0]       seq     (uint8_t)   0..255 wrapping frame sequence number
//   [1..4]    ts_ms   (uint32_t)  sender millisecond timestamp
//   [5..6]    can_id  (uint16_t)  11-bit standard CAN identifier
//   [7]       dlc     (uint8_t)   payload length (0..8)
//   [8..8+n]  data    (uint8_t[]) raw CAN payload bytes
//   [8+n..+2] crc16   (uint16_t)  CRC-16/CCITT-FALSE over bytes [0 .. 8+n-1]
//
// Each packet is COBS-encoded and terminated with a single 0x00 frame delimiter.

constexpr size_t HEADER_SIZE = 8;
constexpr size_t MAX_CAN_DLC = 8;
constexpr size_t CRC_SIZE = 2;
constexpr size_t MAX_RAW_PACKET_SIZE = HEADER_SIZE + MAX_CAN_DLC + CRC_SIZE;  // 18 bytes
constexpr size_t MAX_ENCODED_PACKET_SIZE = MAX_RAW_PACKET_SIZE + 2;           // 20 bytes (COBS + 0x00)
constexpr uint8_t FRAME_DELIMITER = 0x00;

/** Compute CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF). */
inline uint16_t crc16_ccitt(const uint8_t* data, size_t len) {
    uint16_t crc = 0xFFFF;
    for (size_t i = 0; i < len; ++i) {
        crc ^= static_cast<uint16_t>(data[i]) << 8;
        for (int bit = 0; bit < 8; ++bit) {
            if (crc & 0x8000U) {
                crc = static_cast<uint16_t>((crc << 1) ^ 0x1021U);
            } else {
                crc = static_cast<uint16_t>(crc << 1);
            }
        }
    }
    return crc;
}

/** COBS-encode `len` bytes from `input` into `output` (output needs len + len/254 + 1 bytes). */
inline size_t cobs_encode(const uint8_t* input, size_t len, uint8_t* output) {
    size_t read_idx = 0;
    size_t write_idx = 1;
    size_t code_idx = 0;
    uint8_t code = 1;

    while (read_idx < len) {
        if (input[read_idx] == 0) {
            output[code_idx] = code;
            code = 1;
            code_idx = write_idx++;
            read_idx++;
        } else {
            output[write_idx++] = input[read_idx++];
            code++;
            if (code == 0xFF) {
                output[code_idx] = code;
                code = 1;
                code_idx = write_idx++;
            }
        }
    }

    output[code_idx] = code;
    return write_idx;
}

/**
 * Serialize one CAN frame into a COBS-framed + CRC-16 packet ready for UART transmission.
 * `out_buf` must be at least MAX_ENCODED_PACKET_SIZE bytes.
 * Returns total encoded length (including trailing 0x00 delimiter), or 0 if dlc > MAX_CAN_DLC.
 */
inline size_t encode_can_frame(uint8_t seq,
                               uint32_t ts_ms,
                               uint16_t can_id,
                               uint8_t dlc,
                               const uint8_t* data,
                               uint8_t* out_buf) {
    if (dlc > MAX_CAN_DLC || (dlc > 0 && data == nullptr) || out_buf == nullptr) {
        return 0;
    }

    uint8_t raw[MAX_RAW_PACKET_SIZE];
    raw[0] = seq;
    raw[1] = static_cast<uint8_t>(ts_ms & 0xFFU);
    raw[2] = static_cast<uint8_t>((ts_ms >> 8) & 0xFFU);
    raw[3] = static_cast<uint8_t>((ts_ms >> 16) & 0xFFU);
    raw[4] = static_cast<uint8_t>((ts_ms >> 24) & 0xFFU);
    raw[5] = static_cast<uint8_t>(can_id & 0xFFU);
    raw[6] = static_cast<uint8_t>((can_id >> 8) & 0xFFU);
    raw[7] = dlc;

    for (uint8_t i = 0; i < dlc; ++i) {
        raw[HEADER_SIZE + i] = data[i];
    }

    const size_t payload_len = HEADER_SIZE + dlc;
    const uint16_t crc = crc16_ccitt(raw, payload_len);
    raw[payload_len] = static_cast<uint8_t>(crc & 0xFFU);
    raw[payload_len + 1] = static_cast<uint8_t>((crc >> 8) & 0xFFU);

    const size_t encoded_len = cobs_encode(raw, payload_len + CRC_SIZE, out_buf);
    out_buf[encoded_len] = FRAME_DELIMITER;
    return encoded_len + 1;
}

}  // namespace telemetry
